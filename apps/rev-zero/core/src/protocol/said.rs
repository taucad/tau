//! Where a piece of what is said aloud belongs.
//!
//! The words come in pieces while both sides may talk. The last piece of what the person said is often written down when
//! the answer to it has begun, and some pieces are empty.

/// Who speaks in a conversation by voice.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Speaker {
    Person,
    Assistant,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PieceGoes {
    /// It opens or goes on with what is being said now.
    Now,
    /// It is a space at the end of the last line.
    OntoLast,
    /// It belongs to what the person said before the answer began.
    OntoPerson,
    Nowhere,
}

/// `last`: who has the last line. `is_late`: it was said before that line began. `person_spoke`: the person has a line.
pub fn piece_goes(last: Option<Speaker>, from: Speaker, is_empty: bool, is_late: bool, person_spoke: bool) -> PieceGoes {
    match last {
        Some(last) if last != from => match from {
            _ if is_empty => PieceGoes::Nowhere,
            Speaker::Person if is_late && person_spoke => PieceGoes::OntoPerson,
            _ => PieceGoes::Now,
        },
        Some(_) if is_empty => PieceGoes::OntoLast,
        None if is_empty => PieceGoes::Nowhere,
        _ => PieceGoes::Now,
    }
}

/// A line of what was said since the last request.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct SaidLine {
    pub speaker: Speaker,
    pub is_whole: bool,
}

/// The voice's “mm-hm” does not end what the person says, but its “how tall?” does.
pub fn is_whole(speaker: Speaker, letters: usize, asks: bool) -> bool {
    speaker == Speaker::Person || letters > 12 || asks
}

/// The person's last line.
pub fn persons_last(lines: &[SaidLine]) -> Option<usize> {
    lines.iter().rposition(|line| line.speaker == Speaker::Person)
}

/// Where the person's newest words begin: after the last whole line of the voice that they answered.
pub fn newest_begin(lines: &[SaidLine]) -> usize {
    let end = persons_last(lines).unwrap_or(lines.len());
    lines[..end].iter().rposition(|line| line.speaker == Speaker::Assistant && line.is_whole).map_or(0, |place| place + 1)
}

/// Where words go that open or go on with what is being said now.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WordsGo {
    /// Onto the last line.
    OntoLast,
    /// Into a line of their own.
    NewLine,
    /// The voice repeats what the conversation has already.
    NotKept,
}

pub fn words_go(last: Option<Speaker>, from: Speaker, is_repeating: bool) -> WordsGo {
    match last {
        _ if from == Speaker::Assistant && is_repeating => WordsGo::NotKept,
        Some(last) if last == from => WordsGo::OntoLast,
        _ => WordsGo::NewLine,
    }
}

/// Whether a line joins the one before it in a request: only the person's own do.
pub fn lines_join(last: Option<Speaker>, next: Speaker) -> bool {
    last == Some(Speaker::Person) && next == Speaker::Person
}

/// A second of quiet ends what was being said. The next words stand by themselves, and so do those of the other one.
/// `last`: who spoke last, and until when, in milliseconds.
pub fn begins_anew(last: Option<Speaker>, until: f64, from: Speaker, start: f64) -> bool {
    last != Some(from) || start > until + 1_000.0
}
