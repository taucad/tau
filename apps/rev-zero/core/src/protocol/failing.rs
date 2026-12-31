//! What it means that a request to a model brought no answer: whether another model may do better, whether the request is
//! sent again, and whether it stands in the way of every agent.
//!
//! A platform says which of these it met. It draws no conclusion from it.

use super::{Failure, Pause};

/// Why no answer came.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum AnswerFault {
    /// The work was stopped.
    Cancelled,
    /// The connection was ended from this side, with the work or by the system.
    LineCut,
    /// The connection broke or never came about.
    Line { is_offline: bool },
    /// The answer stopped before its end.
    Unfinished,
    /// Tau could not be reached for a sign-in that counts.
    Unreachable,
    SignedOut,
    /// Another fault of the account.
    Account,
    /// The person has not allowed the company.
    NotAllowed,
    NoCredit,
    /// Tau answered with this status instead.
    Status { code: u16 },
    Other,
}

/// What an agent among several does about it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum FaultMeets {
    /// It is this agent's alone.
    One { failure: Failure },
    /// It stands in everybody's way.
    All { why: Pause },
}

/// Whether the model or the way to it failed, so that another one may do better.
#[cfg_attr(not(kani), uniffi::export)]
pub fn model_failed(fault: AnswerFault) -> bool {
    matches!(fault, AnswerFault::Status { code: 404 | 429 | 500.. })
}

/// Whether Tau could not answer at all: offline, signed out, without credit or permission, or down. A model on the device
/// needs none of these.
#[cfg_attr(not(kani), uniffi::export)]
pub fn is_out_of_reach(fault: AnswerFault) -> bool {
    match fault {
        AnswerFault::LineCut
        | AnswerFault::Line { .. }
        | AnswerFault::Unreachable
        | AnswerFault::SignedOut
        | AnswerFault::Account
        | AnswerFault::NotAllowed
        | AnswerFault::NoCredit => true,
        AnswerFault::Status { .. } => model_failed(fault),
        AnswerFault::Cancelled | AnswerFault::Unfinished | AnswerFault::Other => false,
    }
}

/// Whether the connection ended before the reply did, so that `line_broke` says what comes next.
#[cfg_attr(not(kani), uniffi::export)]
pub fn is_line_broken(fault: AnswerFault) -> bool {
    matches!(fault, AnswerFault::Line { .. } | AnswerFault::Unfinished | AnswerFault::Unreachable)
}

/// `is_away` is whether the app is off the screen, and `has_answered` whether the agent's model has said more than words,
/// so that no other can go on in its place.
#[cfg_attr(not(kani), uniffi::export)]
pub fn fault_meets(fault: AnswerFault, is_away: bool, has_answered: bool) -> FaultMeets {
    let one = |failure| FaultMeets::One { failure };
    let all = |why| FaultMeets::All { why };
    match fault {
        AnswerFault::SignedOut => all(Pause::SignedOut),
        AnswerFault::NoCredit => all(Pause::NoCredit),
        AnswerFault::NotAllowed => all(Pause::ModelPaused),
        AnswerFault::LineCut | AnswerFault::Line { .. } if is_away => all(Pause::Suspended),
        AnswerFault::Line { is_offline: true } => all(Pause::Offline),
        AnswerFault::Status { code } if !model_failed(fault) || code == 404 && has_answered => one(Failure::Rejected),
        _ => one(Failure::Transient),
    }
}
