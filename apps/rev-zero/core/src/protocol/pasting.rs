//! What a paste brings into a request: the words, or the pictures on the clipboard.

/// What is taken from the clipboard.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum PasteBrings {
    /// Whatever the field that is written in makes of it.
    Words,
    /// The files of pictures.
    Files,
    /// A picture without a file.
    Picture,
}

/// `has_files`: there are files of pictures. A copied file has its name beside it as words, and nobody who copied it means
/// the name. Words that were copied from a page or a document can have a picture of themselves beside them, and there the
/// words are meant. `is_for_request`: the person writes a request or nothing else. `has_room`: it takes another picture.
#[cfg_attr(not(kani), uniffi::export)]
pub fn paste_brings(has_files: bool, has_words: bool, has_picture: bool, is_for_request: bool, has_room: bool) -> PasteBrings {
    if !is_for_request || !has_room {
        PasteBrings::Words
    } else if has_files {
        PasteBrings::Files
    } else if has_picture && !has_words {
        PasteBrings::Picture
    } else {
        PasteBrings::Words
    }
}
