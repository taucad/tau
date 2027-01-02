//! Pairing a device with a computer, the account's list of devices, and whether a device is served (LC-I9 to LC-I11).
//!
//! The computer's side, as one step. In `LinkPairing.tla` the events are `ShowCode`, `Attempt`, `Confirm`, `Refuse`,
//! `TakeList`, `Crash`, and for [`Event::Ask`] `Open`, `Accept` and `SendRow` with the guards `MayOpen` and `MayGoOn`.
//!
//! What the shell does with it: it writes the next state to disk before it does what the step says, all but
//! [`Computer::pairing`], which is memory. It closes each session whose device [`Computer::serves`] refuses when a list
//! was taken. Checking and accepting are one step: nothing waits between the two.
//!
//! **Time.** The computer fetches the list from the API itself. Its age runs from the moment the fetch was *sent*. An
//! answer can be held up on its way, and the list in it is only as new as the question. The clock in the state never goes
//! back, whatever the shell reads. That it also goes on, through sleep and a restart, is taken as given.

use crate::ids::{Device, Time};

/// How many places the account's list has. A place is never used for a second device.
pub const DEVICES: usize = 16;

/// What the account says about the device in one place.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Standing {
    Absent,
    Listed,
    /// For good.
    Removed,
}

/// The account's list. Each change gives it a higher number, from 1.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct List {
    pub number: u64,
    pub places: [Standing; DEVICES],
}

/// The code on the computer's screen. A secret is named by its number here. Its bytes stay with the handshake.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Pairing {
    /// No code is shown, or its secret is used up.
    Idle,
    Shown {
        secret: u64,
        ends: Time,
    },
    /// A device used the secret, and the person has not said yes or no.
    Started {
        secret: u64,
        ends: Time,
        device: Device,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Computer {
    /// The latest time that was read.
    pub clock: Time,
    /// The greatest age of a list, in seconds, under which a device is served.
    pub limit: u64,
    /// The newest list. Number 0: none was fetched yet.
    pub list: List,
    /// When the newest good fetch was sent.
    pub asked: Time,
    /// The devices that were confirmed here, by their place.
    pub stored: [bool; DEVICES],
    /// How many secrets were made so far. The newest has this number.
    pub secrets: u64,
    pub pairing: Pairing,
}

/// What a device wants, or what is about to be done for it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Act {
    OpenSession,
    AcceptCommand,
    SendRow,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Event {
    /// The person wants to pair. The secret is good for so many seconds.
    ShowCode {
        life: u64,
    },
    /// A handshake came whose seal is good for this secret. It is the secret's one attempt.
    Attempt {
        secret: u64,
        device: Device,
    },
    /// The person at the computer says yes to this device: both show the same short code.
    Confirm {
        secret: u64,
        device: Device,
    },
    Refuse,
    /// The API answered a fetch that was sent at `asked`.
    TakeList {
        list: List,
        asked: Time,
    },
    Ask {
        device: Device,
        act: Act,
    },
    /// The computer's program starts again.
    Crash,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Why {
    /// No device was confirmed here under this place.
    NotPaired,
    NotListed,
    Removed,
    /// The list is older than the limit, or there is none.
    OldList,
    /// The secret is used, over, or not the one on the screen.
    NoSecret,
    /// The list is older than the one that is held, or is no answer that the API can give.
    NoNewList,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Say {
    Nothing,
    /// Show a new secret, with this number.
    Show(u64),
    /// Answer the handshake and show the short code.
    Answer,
    /// The device is stored.
    Stored(Device),
    /// The list counts. Close the session of each device that is not served any more.
    Taken,
    /// Do it.
    Serve,
    Refuse(Why),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Step {
    pub next: Computer,
    pub say: Say,
}

impl Computer {
    /// A computer that was just set up.
    pub const fn start(now: Time, limit: u64) -> Computer {
        Computer {
            clock: now,
            limit,
            list: List {
                number: 0,
                places: [Standing::Absent; DEVICES],
            },
            asked: Time(0),
            stored: [false; DEVICES],
            secrets: 0,
            pairing: Pairing::Idle,
        }
    }

    /// Whether the list is there and not older than the limit. In the model: `Fresh`.
    pub fn is_fresh(&self) -> bool {
        self.list.number > 0 && self.clock.0.saturating_sub(self.asked.0) <= self.limit
    }

    /// Whether the account's list lets this device in now.
    fn lists(&self, device: Device) -> Result<(), Why> {
        match self.list.places.get(device.0 as usize) {
            Some(Standing::Removed) => Err(Why::Removed),
            Some(Standing::Listed) if self.is_fresh() => Ok(()),
            Some(Standing::Listed) => Err(Why::OldList),
            _ => Err(Why::NotListed),
        }
    }

    /// The one check for a session that opens, a command that is accepted and a row that is sent.
    pub fn serves(&self, device: Device) -> Result<(), Why> {
        self.lists(device)?;
        if self.stored[device.0 as usize] {
            Ok(())
        } else {
            Err(Why::NotPaired)
        }
    }
}

pub fn step(state: Computer, now: Time, event: Event) -> Step {
    let state = Computer {
        clock: if now > state.clock { now } else { state.clock },
        ..state
    };
    let refuse = |why| Step {
        next: state,
        say: Say::Refuse(why),
    };
    match event {
        Event::ShowCode { life } => {
            let Some(secret) = state.secrets.checked_add(1) else {
                return refuse(Why::NoSecret);
            };
            let ends = Time(state.clock.0.saturating_add(life));
            let next = Computer {
                secrets: secret,
                pairing: Pairing::Shown { secret, ends },
                ..state
            };
            Step {
                next,
                say: Say::Show(secret),
            }
        }
        Event::Attempt { secret: used, device } => match state.pairing {
            Pairing::Shown { secret, ends } if secret == used && state.clock < ends => Step {
                next: Computer {
                    pairing: Pairing::Started { secret, ends, device },
                    ..state
                },
                say: Say::Answer,
            },
            _ => refuse(Why::NoSecret),
        },
        Event::Confirm {
            secret: seen,
            device: named,
        } => match state.pairing {
            Pairing::Started { secret, ends, device } if secret == seen && device == named && state.clock < ends => {
                if let Err(why) = state.lists(device) {
                    return refuse(why);
                }
                let mut next = Computer {
                    pairing: Pairing::Idle,
                    ..state
                };
                next.stored[device.0 as usize] = true;
                Step {
                    next,
                    say: Say::Stored(device),
                }
            }
            _ => refuse(Why::NoSecret),
        },
        Event::Refuse => match state.pairing {
            Pairing::Started { .. } | Pairing::Shown { .. } => Step {
                next: Computer {
                    pairing: Pairing::Idle,
                    ..state
                },
                say: Say::Nothing,
            },
            Pairing::Idle => Step {
                next: state,
                say: Say::Nothing,
            },
        },
        Event::TakeList { list, asked } => match take_list(&state, list, asked) {
            Some(next) => Step { next, say: Say::Taken },
            None => refuse(Why::NoNewList),
        },
        Event::Ask { device, .. } => match state.serves(device) {
            Ok(()) => Step {
                next: state,
                say: Say::Serve,
            },
            Err(why) => refuse(why),
        },
        Event::Crash => Step {
            next: Computer {
                pairing: Pairing::Idle,
                ..state
            },
            say: Say::Nothing,
        },
    }
}

/// A list with a higher number is taken. The same list again only counts as heard later. A device that was removed stays
/// removed, whatever a later list says.
fn take_list(state: &Computer, mut list: List, asked: Time) -> Option<Computer> {
    if list.number == 0 || list.number < state.list.number || asked > state.clock {
        return None;
    }
    let mut next = *state;
    let mut at = 0;
    while at < DEVICES {
        if state.list.places[at] == Standing::Removed {
            list.places[at] = Standing::Removed;
        }
        if list.number == state.list.number && list.places[at] != state.list.places[at] {
            return None;
        }
        if list.places[at] == Standing::Removed {
            next.stored[at] = false;
        }
        at += 1;
    }
    next.list = list;
    if asked > state.asked {
        next.asked = asked;
    }
    Some(next)
}
