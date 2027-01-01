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
    /// The connection broke or never came about. `is_offline`: the system says that there is no network now. It has to be
    /// the same source that later says that there is one, because nothing else ends the pause that this leads to. A request
    /// that says so by itself while the system has a network is a line that broke.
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
    /// Tau says by name that this model does not answer for now, and that the same request would meet the same answer:
    /// Tau paused the model, or the company behind it does not serve Tau's account. The status that came with it does not
    /// count.
    ModelOut,
    /// Tau says by name that the same request would meet the same answer whichever model is asked: it is too large, or
    /// the account may not spend. The status that came with it does not count.
    Refused,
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
    matches!(fault, AnswerFault::Status { code: 404 | 429 | 500.. } | AnswerFault::ModelOut)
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
        AnswerFault::Status { .. } | AnswerFault::ModelOut => model_failed(fault),
        AnswerFault::Cancelled | AnswerFault::Unfinished | AnswerFault::Refused | AnswerFault::Other => false,
    }
}

/// Whether the connection ended before the reply did, so that `line_broke` says what comes next.
#[cfg_attr(not(kani), uniffi::export)]
pub fn is_line_broken(fault: AnswerFault) -> bool {
    matches!(fault, AnswerFault::Line { .. } | AnswerFault::Unfinished | AnswerFault::Unreachable)
}

/// `is_away` is whether the app is off the screen, and `has_answered` whether the agent's model has said more than words.
/// `goes_elsewhere` is whether the next request goes to another model than the one that failed (`flight_step`): the person
/// has chosen another since, or the app picks. Then what this model refused says nothing about the next, and the agent goes
/// on. It is counted as a failure that passes, so after `MAXIMUM_RETRIES` of them the work ends all the same.
#[cfg_attr(not(kani), uniffi::export)]
pub fn fault_meets(fault: AnswerFault, is_away: bool, has_answered: bool, goes_elsewhere: bool) -> FaultMeets {
    let one = |failure| FaultMeets::One { failure };
    let all = |why| FaultMeets::All { why };
    let lasting = one(if goes_elsewhere { Failure::Transient } else { Failure::Rejected });
    match fault {
        AnswerFault::SignedOut => all(Pause::SignedOut),
        AnswerFault::NoCredit => all(Pause::NoCredit),
        // Each thread has a model of its own, so a company that the person has not allowed is in the way of the one
        // that asks it, and of nobody else. Nothing was sent, and nothing is sent again until they allow it or choose
        // another model.
        AnswerFault::NotAllowed => lasting,
        AnswerFault::LineCut | AnswerFault::Line { .. } if is_away => all(Pause::Suspended),
        AnswerFault::Line { is_offline: true } => all(Pause::Offline),
        AnswerFault::Status { code } if !model_failed(fault) || code == 404 && has_answered => lasting,
        // Asking the same model again changes nothing, however often.
        AnswerFault::ModelOut | AnswerFault::Refused => lasting,
        _ => one(Failure::Transient),
    }
}

/// What the name of a refusal of Tau's means, where it gave one. The core has the table of names (`refusals.rs`), which
/// is Tau's own and is held against it by `scripts/lint.sh`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum RefusalName {
    /// The name says "never again as it is", and it is about the model: Tau paused it, does not have it, or the company
    /// behind it does not serve the account that Tau pays it from. Another model may answer.
    ModelOut,
    /// The name says "never again as it is", whichever model is asked.
    Lasting,
    /// Any other name, or none.
    Other,
}

/// The name of a refusal, from the three places where Tau writes one. Before a stream begins the answer is
/// `{"error": {"type": NAME}}`. Once it has begun the line is `{"code": NAME, "error": {"type": "tau_gateway", "code":
/// NAME}}`. Each argument is what the name in that place means, and `Other` where there is none or it is no name of the
/// table. The first place that says something counts.
#[cfg_attr(not(kani), uniffi::export)]
pub fn refusal_read(inner_code: RefusalName, outer_code: RefusalName, inner_type: RefusalName) -> RefusalName {
    match (inner_code, outer_code, inner_type) {
        (RefusalName::Other, RefusalName::Other, name) | (RefusalName::Other, name, _) | (name, _, _) => name,
    }
}

/// The fault of an answer that came with a status and, perhaps, a name. A name that says "never again as it is" counts
/// before the status, so that a 503 with such a name is not taken for an outage that passes. A line of a stream has no
/// status: there `code` is 0.
#[cfg_attr(not(kani), uniffi::export)]
pub fn refusal_fault(code: u16, name: RefusalName) -> AnswerFault {
    match name {
        RefusalName::ModelOut => AnswerFault::ModelOut,
        RefusalName::Lasting => AnswerFault::Refused,
        RefusalName::Other if code == 0 => AnswerFault::Other,
        RefusalName::Other => AnswerFault::Status { code },
    }
}

/// How long a model that failed is passed over when the app picks one, in seconds.
pub const RESTS_SECONDS: u64 = 10 * 60;
/// The same for one that Tau says is out, when Tau does not say until when.
pub const OUT_SECONDS: u64 = 60 * 60;
/// Nothing that an answer says keeps a model out for longer than this without being asked again.
pub const LONGEST_OUT_SECONDS: u64 = 24 * 60 * 60;

/// For how many seconds a model is passed over after this fault. `back_in`: in how many seconds Tau says it answers again,
/// where it says so. Zero when the fault is none of the model's. A model that the person chose themselves is still asked
/// when they say to go on: this only steers what the app picks.
#[cfg_attr(not(kani), uniffi::export)]
pub fn model_rests(fault: AnswerFault, back_in: Option<u64>) -> u64 {
    match fault {
        _ if !model_failed(fault) => 0,
        AnswerFault::ModelOut => match back_in {
            Some(seconds) if seconds > 0 => seconds.min(LONGEST_OUT_SECONDS),
            _ => OUT_SECONDS,
        },
        _ => RESTS_SECONDS,
    }
}

/// What the app says when a model is out.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum OutSays {
    /// "‹Model› is not available right now. Choose another model, or resume later."
    Out,
    /// The same, and "It should be back ‹day and time›."
    OutUntil,
}

/// `back_in` as for [`model_rests`]. A time is said only when Tau gave one that is still to come.
#[cfg_attr(not(kani), uniffi::export)]
pub fn out_says(back_in: Option<u64>) -> OutSays {
    match back_in {
        Some(seconds) if seconds > 0 => OutSays::OutUntil,
        _ => OutSays::Out,
    }
}
