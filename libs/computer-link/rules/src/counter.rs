//! The strict counter of one session's records (LC-I7).
//!
//! Each side counts what it sends and what it takes, from 0. A record is taken only with exactly the next number, so a
//! record that is late, repeated or left out ends the session. The number is the nonce of the seal, so none is ever used
//! twice: a session that has used the last one is over, and the two sides open another with new keys.
//!
//! In `LinkDelivery.tla` this is `drecv` and `crecv` with the guard `Strict`, in `Take` and `TakeRow`.

/// No record has this number. Noise keeps it for itself.
pub const END: u64 = u64::MAX;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Counter {
    /// The number of the next record that this side sends.
    pub send: u64,
    /// The number of the next record that this side takes.
    pub take: u64,
    /// A session that is over stays over.
    pub is_open: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Event {
    /// This side has a record to send.
    Send,
    /// A record came. Its seal is good for this number.
    Take(u64),
    /// The connection is gone, or the shell ends the session.
    Cut,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Say {
    Nothing,
    /// Seal the record with this number and send it.
    Number(u64),
    /// The record counts.
    Taken,
    /// The session is over. Nothing more is sent or taken in it, and its keys are forgotten.
    Close,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Step {
    pub next: Counter,
    pub say: Say,
}

impl Counter {
    /// A session that has just opened, with keys of its own.
    pub const START: Counter = Counter {
        send: 0,
        take: 0,
        is_open: true,
    };
}

pub fn step(state: Counter, event: Event) -> Step {
    let close = Step {
        next: Counter {
            is_open: false,
            ..state
        },
        say: Say::Close,
    };
    if !state.is_open {
        return close;
    }
    match event {
        Event::Send if state.send != END => Step {
            next: Counter {
                send: state.send + 1,
                ..state
            },
            say: Say::Number(state.send),
        },
        Event::Take(number) if number == state.take && number != END => Step {
            next: Counter {
                take: number + 1,
                ..state
            },
            say: Say::Taken,
        },
        _ => close,
    }
}
