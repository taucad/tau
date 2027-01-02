//! A call from the computer to a device: one tool of Stage 1, run by the one device that its row names (LC-I4).
//!
//! Two sides and a step for each. The rows of a call are in the thread's log: the call, then at most one claim, then one
//! outcome. In `LinkDelivery.tla`, with `Deadline = "claim"`, the computer's events are `Take` of a claim or a result and
//! `GiveUp`. The device's events are `Claim`, `TakeRow`, `Start`, `Effect`, `Finish`, `Unsure` and `DeviceCrash`.
//!
//! What the shells do: the computer sends a row, and tells the agent an outcome, only when the row is on disk. The device
//! writes the next state to disk before it does what the step says, all but [`Held::running`], which is memory.

use crate::ids::{Device, Time};

/// How a call ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Outcome {
    /// The device ran it.
    Done,
    /// It may have run, and it may still run. Nobody tries it again by itself.
    Unknown,
    /// Nobody claimed it. It has not run and never will.
    Away,
}

/// What the log says about one call, at the computer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Call {
    pub device: Device,
    /// From this time on no claim is granted. It is earlier than the program's own limit for a tool.
    pub deadline: Time,
    /// The latest time that was read.
    pub clock: Time,
    pub is_claimed: bool,
    pub outcome: Option<Outcome>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Event {
    /// A device asks for the call.
    Claim(Device),
    /// A device says how it went: it ran, or the device cannot tell.
    Result { from: Device, has_run: bool },
    /// Time has passed. In the model: `GiveUp`.
    Tick,
}

/// A row that the computer adds to the log.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Row {
    Claim,
    Outcome(Outcome),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Say {
    Nothing,
    Add(Row),
    /// The log has the answer already, and it goes to the device again.
    Has(Row),
    /// The deadline has passed. The outcome follows with the next tick.
    Late,
    /// Not the device that the call names, or a result without a claim. It adds nothing, and the session ends.
    Wrong,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Step {
    pub next: Call,
    pub say: Say,
}

impl Call {
    /// In the model: `Ask`.
    pub const fn ask(device: Device, now: Time, deadline: Time) -> Call {
        Call {
            device,
            deadline,
            clock: now,
            is_claimed: false,
            outcome: None,
        }
    }

    fn close(self, outcome: Outcome) -> Step {
        Step {
            next: Call {
                outcome: Some(outcome),
                ..self
            },
            say: Say::Add(Row::Outcome(outcome)),
        }
    }
}

/// The computer's step.
pub fn step(state: Call, now: Time, event: Event) -> Step {
    let state = Call {
        clock: if now > state.clock { now } else { state.clock },
        ..state
    };
    let stay = |say| Step { next: state, say };
    if let Event::Claim(from) | Event::Result { from, .. } = event
        && from != state.device
    {
        return stay(Say::Wrong);
    }
    if let Some(outcome) = state.outcome {
        return match event {
            Event::Tick => stay(Say::Nothing),
            _ => stay(Say::Has(Row::Outcome(outcome))),
        };
    }
    let is_late = state.clock >= state.deadline;
    match event {
        Event::Claim(_) if state.is_claimed => stay(Say::Has(Row::Claim)),
        Event::Claim(_) if is_late => stay(Say::Late),
        Event::Claim(_) => Step {
            next: Call {
                is_claimed: true,
                ..state
            },
            say: Say::Add(Row::Claim),
        },
        Event::Result { .. } if !state.is_claimed => stay(Say::Wrong),
        Event::Result { has_run: true, .. } => state.close(Outcome::Done),
        Event::Result { has_run: false, .. } => state.close(Outcome::Unknown),
        Event::Tick if !is_late => stay(Say::Nothing),
        Event::Tick if state.is_claimed => state.close(Outcome::Unknown),
        Event::Tick => state.close(Outcome::Away),
    }
}

/// How far the device is with a call that it has in hand.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Running {
    No,
    BeforeEffect,
    AfterEffect,
}

/// One call, at a device that holds its row.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Held {
    pub me: Device,
    /// The device that the call names.
    pub device: Device,
    /// The claim is in the outbox, or was.
    pub has_claimed: bool,
    /// The claim is in the log.
    pub is_granted: bool,
    /// The outcome is in the log.
    pub is_closed: bool,
    /// "Started" is on disk.
    pub is_started: bool,
    /// The result that is in the outbox, or was: whether it ran for certain.
    pub has_run: Option<bool>,
    pub running: Running,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Move {
    Claim,
    /// A row of this call came from the log.
    TakeRow(Row),
    Start,
    Effect,
    Finish,
    /// The call was started before a restart, and nobody knows how far it came.
    Unsure,
    /// The app starts again.
    Crash,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Do {
    Nothing,
    SendClaim,
    /// Run the tool, once.
    Run,
    SendResult {
        has_run: bool,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Moved {
    pub next: Held,
    pub act: Do,
}

impl Held {
    /// The call's row came.
    pub const fn take(me: Device, device: Device) -> Held {
        Held {
            me,
            device,
            has_claimed: false,
            is_granted: false,
            is_closed: false,
            is_started: false,
            has_run: None,
            running: Running::No,
        }
    }

    /// In the model: `Mine`.
    fn is_mine(&self) -> bool {
        self.me == self.device && !self.is_closed && self.has_run.is_none()
    }
}

/// The device's step.
pub fn device_step(state: Held, event: Move) -> Moved {
    let to = |next, act| Moved { next, act };
    let is_idle = state.running == Running::No;
    match event {
        Move::Claim if state.is_mine() && !state.has_claimed => to(
            Held {
                has_claimed: true,
                ..state
            },
            Do::SendClaim,
        ),
        Move::TakeRow(Row::Claim) => to(
            Held {
                is_granted: true,
                ..state
            },
            Do::Nothing,
        ),
        Move::TakeRow(Row::Outcome(_)) => to(
            Held {
                is_closed: true,
                ..state
            },
            Do::Nothing,
        ),
        Move::Start if state.is_mine() && state.is_granted && is_idle && !state.is_started => to(
            Held {
                is_started: true,
                running: Running::BeforeEffect,
                ..state
            },
            Do::Nothing,
        ),
        Move::Effect if state.running == Running::BeforeEffect => to(
            Held {
                running: Running::AfterEffect,
                ..state
            },
            Do::Run,
        ),
        Move::Finish if state.running == Running::AfterEffect => to(
            Held {
                running: Running::No,
                has_run: Some(true),
                ..state
            },
            Do::SendResult { has_run: true },
        ),
        Move::Unsure if state.is_mine() && is_idle && state.is_started => to(
            Held {
                has_run: Some(false),
                ..state
            },
            Do::SendResult { has_run: false },
        ),
        Move::Crash => to(
            Held {
                running: Running::No,
                ..state
            },
            Do::Nothing,
        ),
        _ => to(state, Do::Nothing),
    }
}
