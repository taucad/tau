//! Nothing that is said aloud is lost, or written down as somebody else's.

use crate::protocol::*;

#[kani::proof]
fn no_word_is_lost_or_changes_its_speaker() {
    let (last, from): (Option<Speaker>, Speaker) = kani::any();
    let (is_empty, is_late, person_spoke): (bool, bool, bool) = kani::any();
    // Whoever has the last line has a line.
    kani::assume(last != Some(Speaker::Person) || person_spoke);
    match piece_goes(last, from, is_empty, is_late, person_spoke) {
        // An empty piece never cuts in two what the other one says.
        PieceGoes::Now => assert!(!is_empty),
        PieceGoes::OntoLast => assert!(last == Some(from)),
        PieceGoes::OntoPerson => assert!(from == Speaker::Person && person_spoke),
        PieceGoes::Nowhere => assert!(is_empty),
    }
}
