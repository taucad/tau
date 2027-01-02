//! The two things about a computer that leave without being sealed for a device: a notification (LC-I13) and an offer
//! (LC-I21).
//!
//! Each is made only from closed lists and small numbers. Neither has a field for a text, a path, a code or a token, and
//! its bytes have one fixed length. Each value has one form in bytes, and any other bytes are refused, so nothing can be
//! put beside what is meant. The app finds the words for a kind. A random key is left out on purpose: 16 free bytes
//! could hold a token.

use crate::ids::Thread;

/// What a notification is about.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
#[repr(u8)]
pub enum Kind {
    Answered = 1,
    Asks = 2,
    Failed = 3,
    Stopped = 4,
    NotConfirmed = 5,
}

impl Kind {
    fn read(byte: u8) -> Option<Kind> {
        Some(match byte {
            1 => Kind::Answered,
            2 => Kind::Asks,
            3 => Kind::Failed,
            4 => Kind::Stopped,
            5 => Kind::NotConfirmed,
            _ => return None,
        })
    }
}

/// A notification: a hint to look. What happened is in the log.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Notice {
    pub kind: Kind,
    /// The computer, by its place in the account's list.
    pub computer: u16,
    pub thread: Thread,
}

/// `kind 1   computer 2   thread 4`, high bytes first.
pub const NOTICE: usize = 7;

impl Notice {
    pub fn write(&self) -> [u8; NOTICE] {
        let [a, b] = self.computer.to_be_bytes();
        let [c, d, e, f] = self.thread.0.to_be_bytes();
        [self.kind as u8, a, b, c, d, e, f]
    }

    /// The notification that these bytes are, or nothing.
    pub fn read(bytes: &[u8; NOTICE]) -> Option<Notice> {
        let [kind, a, b, c, d, e, f] = *bytes;
        let thread = Thread(u32::from_be_bytes([c, d, e, f]));
        Some(Notice {
            kind: Kind::read(kind)?,
            computer: u16::from_be_bytes([a, b]),
            thread,
        })
    }
}

/// What a computer can offer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
#[repr(u8)]
pub enum Thing {
    ClaudeCode = 1,
    Codex = 2,
    Grok = 3,
    Slicer = 4,
    Printer = 5,
    Kernel = 6,
}

impl Thing {
    fn read(byte: u8) -> Option<Thing> {
        Some(match byte {
            1 => Thing::ClaudeCode,
            2 => Thing::Codex,
            3 => Thing::Grok,
            4 => Thing::Slicer,
            5 => Thing::Printer,
            6 => Thing::Kernel,
            _ => return None,
        })
    }
}

/// Why something cannot be used now. The app says what fixes it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
#[repr(u8)]
pub enum Reason {
    NotInstalled = 1,
    TooOld = 2,
    SignedOut = 3,
    /// Nobody turned it on at the computer.
    TurnedOff = 4,
    /// Its vendor has no row that allows it (LC-D6).
    NotAllowed = 5,
    /// Its first event names a tool, a server or a plugin that is not ours (LC-I37).
    NotOnlyOurs = 6,
    LimitReached = 7,
    /// The program does not answer.
    Silent = 8,
}

impl Reason {
    fn read(byte: u8) -> Option<Reason> {
        Some(match byte {
            1 => Reason::NotInstalled,
            2 => Reason::TooOld,
            3 => Reason::SignedOut,
            4 => Reason::TurnedOff,
            5 => Reason::NotAllowed,
            6 => Reason::NotOnlyOurs,
            7 => Reason::LimitReached,
            8 => Reason::Silent,
            _ => return None,
        })
    }
}

/// Something that is not ready always has a reason, and something that is ready has none.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Readiness {
    Ready,
    Not(Reason),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Offer {
    pub thing: Thing,
    pub readiness: Readiness,
}

/// `thing 1   reason 1`. Reason 0 is "ready".
pub const OFFER: usize = 2;

impl Offer {
    pub fn write(&self) -> [u8; OFFER] {
        let reason = match self.readiness {
            Readiness::Ready => 0,
            Readiness::Not(reason) => reason as u8,
        };
        [self.thing as u8, reason]
    }

    /// The offer that these bytes are, or nothing.
    pub fn read(bytes: &[u8; OFFER]) -> Option<Offer> {
        let [thing, reason] = *bytes;
        let readiness = if reason == 0 {
            Readiness::Ready
        } else {
            Readiness::Not(Reason::read(reason)?)
        };
        Some(Offer {
            thing: Thing::read(thing)?,
            readiness,
        })
    }
}
