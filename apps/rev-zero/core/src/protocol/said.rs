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
