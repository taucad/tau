//! What a file may say of the checks of a model, and how it is spelled: the words for a state, and the names of prims.
//!
//! A file can be written by anybody, so what it says is a report. Its type is [`SaidState`] and not [`TestState`], and there is
//! no way from the first to the second: whether a test passes is worked out from the record of the app, and from nothing else.

use super::{StudyMet, TestState};

/// How a test stood when a file was written, as the file says it. It is never evidence.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum SaidState {
    Passed,
    Failed,
    Unclear,
    /// It has an answer and nothing to pass, because no limit was set. No list of tests says this of one.
    Answered,
    /// The result with it is of a model that read differently.
    Outdated { was: StudyMet },
    NotRun,
    Beyond,
    SetAside,
}

/// What a file says of a test that stands like this.
pub fn said_of(state: TestState) -> SaidState {
    match state {
        TestState::Passed => SaidState::Passed,
        TestState::Failed => SaidState::Failed,
        TestState::Unclear => SaidState::Unclear,
        TestState::Outdated { was } => SaidState::Outdated { was },
        TestState::NotRun => SaidState::NotRun,
        TestState::Beyond => SaidState::Beyond,
        TestState::SetAside => SaidState::SetAside,
    }
}

/// What the record of a shared study says of its result: that a limit is kept only when there is one.
pub fn study_said(has_limits: bool, met: StudyMet) -> SaidState {
    match (has_limits, met) {
        (false, _) => SaidState::Answered,
        (_, StudyMet::Yes) => SaidState::Passed,
        (_, StudyMet::No) => SaidState::Failed,
        (_, StudyMet::TooClose) => SaidState::Unclear,
    }
}

/// Whether the state speaks of a result. Then the file has to name it with what it was worked out from, so that somebody else
/// can run it again and compare. In the other states it has none.
pub fn speaks_of_result(state: SaidState) -> bool {
    match state {
        SaidState::Passed | SaidState::Failed | SaidState::Unclear | SaidState::Answered | SaidState::Outdated { .. } => true,
        SaidState::NotRun | SaidState::Beyond | SaidState::SetAside => false,
    }
}

const PASSED: &str = "passed";
const FAILED: &str = "failed";
const UNCLEAR: &str = "unclear";

/// The words of a state: how it stands, and for one that is out of date how its result was.
pub fn said_words(state: SaidState) -> (&'static str, Option<&'static str>) {
    match state {
        SaidState::Passed => (PASSED, None),
        SaidState::Failed => (FAILED, None),
        SaidState::Unclear => (UNCLEAR, None),
        SaidState::Answered => ("answered", None),
        SaidState::Outdated { was } => {
            let was = match was {
                StudyMet::Yes => PASSED,
                StudyMet::No => FAILED,
                StudyMet::TooClose => UNCLEAR,
            };
            ("outdated", Some(was))
        }
        SaidState::NotRun => ("notRun", None),
        SaidState::Beyond => ("beyond", None),
        SaidState::SetAside => ("setAside", None),
    }
}

const SAID: [SaidState; 10] = [
    SaidState::Passed,
    SaidState::Failed,
    SaidState::Unclear,
    SaidState::Answered,
    SaidState::Outdated { was: StudyMet::Yes },
    SaidState::Outdated { was: StudyMet::No },
    SaidState::Outdated { was: StudyMet::TooClose },
    SaidState::NotRun,
    SaidState::Beyond,
    SaidState::SetAside,
];

/// The state that has these words, if any.
pub fn said_from_words(state: &str, was: Option<&str>) -> Option<SaidState> {
    let mut place = 0;
    while place < SAID.len() {
        let words = said_words(SAID[place]);
        let is_same = match (words.1, was) {
            (None, None) => true,
            (Some(own), Some(was)) => own == was,
            _ => false,
        };
        if is_same && words.0 == state {
            return Some(SAID[place]);
        }
        place += 1;
    }
    None
}

/// Bytes of the name of a prim that stand for one byte of an id.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PrimSign {
    pub bytes: [u8; 3],
    pub many: usize,
}

fn digit(value: u8) -> u8 {
    if value < 10 { b'0' + value } else { b'a' + value - 10 }
}

fn value(digit: u8) -> Option<u8> {
    match digit {
        b'0'..=b'9' => Some(digit - b'0'),
        b'a'..=b'f' => Some(digit - b'a' + 10),
        _ => None,
    }
}

/// A prim's name has letters, digits and lines only, and begins with no digit. So an id is written sign by sign: letters and
/// digits as they are, a line twice, and any other byte as a line and its two digits. `studies/shelf` is `studies_2fshelf`.
/// No two ids have one name, whatever is in them, and the name of one never depends on the others in the list.
pub fn prim_sign(byte: u8, is_first: bool) -> PrimSign {
    if byte.is_ascii_alphabetic() || (byte.is_ascii_digit() && !is_first) {
        PrimSign { bytes: [byte, 0, 0], many: 1 }
    } else if byte == b'_' {
        PrimSign { bytes: [b'_', b'_', 0], many: 2 }
    } else {
        PrimSign { bytes: [b'_', digit(byte >> 4), digit(byte & 15)], many: 3 }
    }
}

/// The first byte of an id that a name begins with, and how many bytes of the name it takes. `None` for what [`prim_sign`]
/// never writes.
pub fn id_sign(name: &[u8], is_first: bool) -> Option<(u8, usize)> {
    let start = *name.first()?;
    let byte = if start != b'_' {
        start
    } else if *name.get(1)? == b'_' {
        b'_'
    } else {
        value(*name.get(1)?)? * 16 + value(*name.get(2)?)?
    };
    let sign = prim_sign(byte, is_first);
    // One way to write each, or two names would stand for one id.
    (sign.bytes[0] == start && (sign.many < 2 || sign.bytes[1] == name[1]) && (sign.many < 3 || sign.bytes[2] == name[2]))
        .then_some((byte, sign.many))
}
