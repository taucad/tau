use crate::protocol::*;

/// A paste into another field is never taken from it, words are never lost to a picture of them, and what is taken is there.
#[kani::proof]
fn pasting_takes_only_what_is_meant() {
    let (has_files, has_words, has_picture): (bool, bool, bool) = kani::any();
    let (is_for_request, has_room): (bool, bool) = kani::any();
    let brings = paste_brings(has_files, has_words, has_picture, is_for_request, has_room);
    if !is_for_request || !has_room {
        assert!(brings == PasteBrings::Words);
    }
    match brings {
        PasteBrings::Files => assert!(has_files),
        PasteBrings::Picture => assert!(has_picture && !has_words && !has_files),
        // A picture that could be taken is not left behind without words in its place.
        PasteBrings::Words => assert!(!is_for_request || !has_room || has_words || !has_picture),
    }
}
