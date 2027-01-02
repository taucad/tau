//! Proofs of `../devices.rs` (LC-I9, LC-I10, LC-I11). Each is one step from any state that `valid` allows, so it covers a
//! run of any length. All 16 places, every time and every limit are covered.
//!
//! What a state does not remember is kept beside it: for one secret, whichever it is, what became of it, and for one
//! device, when the account removed it.

use crate::devices::{Act, Computer, DEVICES, Event, Pairing, Say, Standing, Step, Why, step};
use crate::ids::{Device, Time};

fn valid(state: &Computer) -> bool {
    let of_secret = |secret: u64| 0 < secret && secret <= state.secrets;
    let pairing = match state.pairing {
        Pairing::Idle => true,
        Pairing::Shown { secret, .. } | Pairing::Started { secret, .. } => of_secret(secret),
    };
    // Any one place: the list is empty before the first fetch, and nobody who was removed is stored.
    let at: usize = kani::any();
    kani::assume(at < DEVICES);
    place_is_valid(state, at)
        && pairing
        && state.asked <= state.clock
        && (state.list.number > 0 || state.asked == Time(0))
}

fn place_is_valid(state: &Computer, at: usize) -> bool {
    (state.list.number > 0 || state.list.places[at] == Standing::Absent)
        && !(state.stored[at] && state.list.places[at] == Standing::Removed)
}

/// Any state that is valid in every place.
fn any_valid() -> Computer {
    let state: Computer = kani::any();
    kani::assume(valid(&state));
    let mut at = 0;
    while at < DEVICES {
        kani::assume(place_is_valid(&state, at));
        at += 1;
    }
    state
}

/// What became of one secret.
#[derive(Clone, Copy, PartialEq, kani::Arbitrary)]
struct Fate {
    secret: u64,
    ends: Time,
    stored: Option<Device>,
    is_refused: bool,
}

impl Fate {
    fn holds(&self, state: &Computer) -> bool {
        let is_over = self.stored.is_some() || self.is_refused;
        (!is_over || self.secret <= state.secrets)
            && match state.pairing {
                Pairing::Shown { secret, ends } | Pairing::Started { secret, ends, .. } if secret == self.secret => {
                    !is_over && ends == self.ends
                }
                _ => true,
            }
    }
}

type Rule = fn(Computer, Time, Event) -> Step;

/// LC-I9. A secret stores at most one device, none after its end or a refusal, and none that was not confirmed.
fn check_pairing(rule: Rule) {
    let state = any_valid();
    let mut fate: Fate = kani::any();
    kani::assume(fate.holds(&state));
    let (now, event): (Time, Event) = (kani::any(), kani::any());
    let Step { next, say } = rule(state, now, event);
    assert!(valid(&next));

    if event == Event::Refuse {
        if let Pairing::Shown { secret, .. } | Pairing::Started { secret, .. } = state.pairing {
            fate.is_refused |= secret == fate.secret;
        }
    }
    if let Say::Show(secret) = say {
        // The secret is new, so what is told of it begins here.
        assert!(secret > state.secrets);
        if let Pairing::Shown { ends, .. } = next.pairing {
            fate.ends = if secret == fate.secret { ends } else { fate.ends };
        }
    }
    if let Say::Stored(device) = say {
        let Pairing::Started {
            secret,
            ends,
            device: tried,
        } = state.pairing
        else {
            panic!("stored without an attempt");
        };
        assert!(event == Event::Confirm { secret, device } && tried == device);
        assert!(now < ends && next.clock < ends);
        assert!(state.list.places[device.0 as usize] == Standing::Listed && next.is_fresh());
        if secret == fate.secret {
            assert!(fate.stored.is_none() && !fate.is_refused && now < fate.ends);
            fate.stored = Some(device);
        }
    }
    assert!(fate.holds(&next));

    // Nothing else stores a device.
    let any: Device = kani::any();
    let at = any.0 as usize;
    if at < DEVICES && next.stored[at] && !state.stored[at] {
        assert!(say == Say::Stored(any));
    }

    kani::cover!(
        matches!(say, Say::Stored(_)) && fate.stored.is_some(),
        "a device is stored"
    );
    kani::cover!(say == Say::Answer, "an attempt");
    kani::cover!(
        matches!(event, Event::Confirm { .. }) && say == Say::Refuse(Why::NoSecret),
        "a yes that is too late"
    );
    kani::cover!(
        matches!(say, Say::Show(_)) && state.pairing != Pairing::Idle,
        "a code in place of another"
    );
}

#[kani::proof]
#[kani::unwind(18)]
fn a_new_computer_serves_nobody() {
    let state = Computer::start(kani::any(), kani::any());
    assert!(valid(&state));
    let fate = Fate {
        secret: kani::any(),
        ends: kani::any(),
        stored: None,
        is_refused: false,
    };
    assert!(fate.holds(&state));
    let removal: Removal = kani::any();
    kani::assume((removal.device.0 as usize) < DEVICES);
    assert!(removal.holds(&state));
    assert!(state.serves(kani::any()).is_err());
    kani::cover!(state.clock.0 > 0);
}

#[kani::proof]
#[kani::unwind(18)]
fn a_secret_stores_one_confirmed_device() {
    check_pairing(step);
}

/// The secret is not used up by the device that it stored.
#[kani::proof]
#[kani::unwind(18)]
#[kani::should_panic]
fn a_mistake_a_secret_works_twice() {
    check_pairing(|state, now, event| {
        let mut step = step(state, now, event);
        if let (Say::Stored(_), Pairing::Started { secret, ends, .. }) = (step.say, state.pairing) {
            step.next.pairing = Pairing::Shown { secret, ends };
        }
        step
    });
}

/// A refused secret can be tried again.
#[kani::proof]
#[kani::unwind(18)]
#[kani::should_panic]
fn a_mistake_a_refused_secret_is_shown_again() {
    check_pairing(|state, now, event| {
        let mut step = step(state, now, event);
        if let (Event::Refuse, Pairing::Started { secret, ends, .. }) = (event, state.pairing) {
            step.next.pairing = Pairing::Shown { secret, ends };
        }
        step
    });
}

/// The secret's end is not looked at when the person says yes.
#[kani::proof]
#[kani::unwind(18)]
#[kani::should_panic]
fn a_mistake_a_late_yes_counts() {
    check_pairing(|state, now, event| {
        let mut later = state;
        if let (Event::Confirm { .. }, Pairing::Started { secret, device, .. }) = (event, state.pairing) {
            later.pairing = Pairing::Started {
                secret,
                ends: Time(u64::MAX),
                device,
            };
        }
        step(later, now, event)
    });
}

/// Scanning the code is enough.
#[kani::proof]
#[kani::unwind(18)]
#[kani::should_panic]
fn a_mistake_scanning_is_enough() {
    check_pairing(|state, now, event| {
        let first = step(state, now, event);
        match (first.say, event) {
            (Say::Answer, Event::Attempt { secret, device }) => {
                step(first.next, now, Event::Confirm { secret, device })
            }
            _ => first,
        }
    });
}

/// The account removes one device at one time, and every list with this number or a higher one says so.
#[derive(Clone, Copy, kani::Arbitrary)]
struct Removal {
    device: Device,
    at: Time,
    number: u64,
}

impl Removal {
    /// The API is taken at its word. A fetch that was sent after the removal gives a list that has it.
    fn is_told(&self, event: &Event) -> bool {
        match event {
            Event::TakeList { list, asked } => {
                (*asked <= self.at || list.number >= self.number)
                    && (list.number < self.number || list.places[self.device.0 as usize] == Standing::Removed)
            }
            _ => true,
        }
    }

    /// A computer that does not know of the removal has not asked since.
    fn holds(&self, state: &Computer) -> bool {
        state.list.places[self.device.0 as usize] == Standing::Removed
            || state.list.number == 0
            || (state.asked <= self.at && state.list.number < self.number)
    }
}

/// LC-I10 and LC-I11. What was removed stays removed and gets nothing, nobody is served under an old list, and so a
/// removed device is served for at most the limit after its removal.
fn check_serving(rule: Rule) {
    let state = any_valid();
    let removal: Removal = kani::any();
    kani::assume((removal.device.0 as usize) < DEVICES && removal.holds(&state));
    let (now, event): (Time, Event) = (kani::any(), kani::any());
    kani::assume(removal.is_told(&event));
    let Step { next, say } = rule(state, now, event);
    assert!(valid(&next));
    assert!(removal.holds(&next));
    assert!(next.limit == state.limit && next.clock >= state.clock && next.clock >= now);
    assert!(next.list.number >= state.list.number && next.asked >= state.asked);

    let at: usize = kani::any();
    kani::assume(at < DEVICES);
    if state.list.places[at] == Standing::Removed {
        assert!(next.list.places[at] == Standing::Removed && !next.stored[at]);
        assert!(say != Say::Stored(Device(at as u16)));
    }
    if let Event::Ask { device, .. } = event {
        let place = device.0 as usize;
        if say == Say::Serve {
            assert!(place < DEVICES && state.stored[place] && state.list.places[place] == Standing::Listed);
            assert!(state.list.number > 0 && next.clock.0 - state.asked.0 <= state.limit);
            if device == removal.device {
                assert!(now <= removal.at || now.0 - removal.at.0 <= state.limit);
            }
        } else {
            assert!(matches!(say, Say::Refuse(_)));
        }
    } else {
        assert!(say != Say::Serve);
    }

    let asks = |wanted| matches!(event, Event::Ask { act, .. } if act == wanted);
    kani::cover!(say == Say::Serve && asks(Act::OpenSession), "a session opens");
    kani::cover!(
        say == Say::Serve && asks(Act::SendRow) && now > removal.at,
        "before the removal is heard"
    );
    kani::cover!(
        say == Say::Refuse(Why::OldList) && asks(Act::AcceptCommand),
        "the list is too old"
    );
    kani::cover!(say == Say::Refuse(Why::Removed), "a removed device asks");
    kani::cover!(
        say == Say::Taken && next.list.number == state.list.number && next.asked > state.asked,
        "heard again"
    );
    kani::cover!(
        say == Say::Taken && next.list.places[at] != state.list.places[at],
        "a new list"
    );
    kani::cover!(now < state.clock && say == Say::Serve, "the clock was read as earlier");
}

#[kani::proof]
#[kani::unwind(18)]
fn a_removed_device_is_served_no_longer_than_the_limit() {
    check_serving(step);
}

/// A later list brings a removed device back.
#[kani::proof]
#[kani::unwind(18)]
#[kani::should_panic]
fn a_mistake_a_list_brings_a_device_back() {
    check_serving(|state, now, event| {
        let mut step = step(state, now, event);
        if let (Say::Taken, Event::TakeList { list, .. }) = (step.say, event) {
            step.next.list = list;
        }
        step
    });
}

/// An older list is taken. In the model: `HigherNumberOnly`.
#[kani::proof]
#[kani::unwind(18)]
#[kani::should_panic]
fn a_mistake_an_older_list_is_taken() {
    check_serving(|state, now, event| match event {
        Event::TakeList { list, asked } if list.number > 0 => {
            let mut next = step(state, now, Event::Crash).next;
            next.list = list;
            next.asked = asked.max(state.asked);
            Step { next, say: Say::Taken }
        }
        _ => step(state, now, event),
    });
}

/// The age is looked at only when a session opens. In the model: `AgeOnEveryRecord`.
#[kani::proof]
#[kani::unwind(18)]
#[kani::should_panic]
fn a_mistake_age_at_opening_only() {
    check_serving(|state, now, event| match event {
        Event::Ask {
            act: Act::AcceptCommand | Act::SendRow,
            ..
        } => {
            let step = step(
                Computer {
                    limit: u64::MAX,
                    ..state
                },
                now,
                event,
            );
            Step {
                next: Computer {
                    limit: state.limit,
                    ..step.next
                },
                ..step
            }
        }
        _ => step(state, now, event),
    });
}

/// The age runs from the time the list arrived. In the model: `AgeFromIssue`.
#[kani::proof]
#[kani::unwind(18)]
#[kani::should_panic]
fn a_mistake_age_from_arrival() {
    check_serving(|state, now, event| match event {
        Event::TakeList { list, .. } => step(
            state,
            now,
            Event::TakeList {
                list,
                asked: now.max(state.clock),
            },
        ),
        _ => step(state, now, event),
    });
}
