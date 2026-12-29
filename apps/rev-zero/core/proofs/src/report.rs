use crate::protocol::*;

/// A name that is let in is one file beside the words: it leads to no other folder, is not hidden, and takes neither the
/// place of the words nor of the PDF.
#[kani::proof]
#[kani::unwind(13)]
fn a_file_stays_in_its_folder() {
    let (name, length): ([u8; 11], usize) = (kani::any(), kani::any());
    kani::assume(length <= name.len());
    let name = &name[..length];
    if is_report_file(name) {
        assert!(!name.is_empty() && name[0] != b'.');
        assert!(name.iter().all(|sign| sign.is_ascii() && !matches!(sign, b'/' | b'\\' | b':' | 0..=31 | 127)));
        assert!(!name.eq_ignore_ascii_case(b"report.md") && !name.eq_ignore_ascii_case(b"report.pdf"));
    }
}

/// What is kept has every picture that its words show, no two files that would be one, and fits into one link.
#[kani::proof]
#[kani::unwind(6)]
fn what_is_kept_is_whole() {
    let (shown, names): ([u8; 2], [u8; 4]) = (kani::any(), kani::any());
    let (pictures, bytes): (usize, u64) = (kani::any(), kani::any());
    kani::assume(pictures <= names.len());
    let is_fine = |name: &u8| *name < 200;
    let same = |one: &u8, other: &u8| one.eq_ignore_ascii_case(other);
    match report_fault(&shown, &names, pictures, bytes, is_fine, same) {
        None => {
            assert!(bytes <= REPORT_BYTES && names.len() + 2 <= REPORT_FILES);
            assert!(shown.iter().all(|picture| names[..pictures].contains(picture)));
            assert!(names.iter().all(is_fine));
            let (one, other) = (crate::any_below(4), crate::any_below(4));
            assert!(one == other || !same(&names[one], &names[other]));
        }
        // What is said to be wrong is wrong.
        Some(ReportFault::Missing(place)) => assert!(!names[..pictures].contains(&shown[place])),
        Some(ReportFault::Name(place)) => assert!(!is_fine(&names[place])),
        Some(ReportFault::Twice) => assert!((0..4).any(|one| (one + 1..4).any(|other| same(&names[one], &names[other])))),
        Some(ReportFault::TooLarge) => assert!(bytes > REPORT_BYTES),
    }
}

/// By induction over a title of any length: the name of a folder has small letters and digits with single dashes between
/// them, and never more than its limit. So it needs no change in an address.
#[kani::proof]
fn a_folder_name_is_plain() {
    let before: FolderName = kani::any();
    let sign: u8 = kani::any();
    kani::assume(before.length <= REPORT_FOLDER_NAME);
    let (after, dash, kept) = folder_name_step(before, sign);
    assert!(after.length <= REPORT_FOLDER_NAME);
    assert!(after.length == before.length + u8::from(dash) + u8::from(kept.is_some()) || (kept.is_none() && after.length == REPORT_FOLDER_NAME));
    // Never first, never last and never two.
    assert!(!dash || (before.length > 0 && kept.is_some()));
    assert!(kept.is_none_or(|sign| sign.is_ascii_lowercase() || sign.is_ascii_digit()));
    // Once it is full, nothing is added.
    assert!(before.length < REPORT_FOLDER_NAME || kept.is_none());
    // A title with a letter in it has a name.
    assert!(before.length > 0 || !sign.is_ascii_alphanumeric() || kept.is_some());
}

/// A new report never takes the folder of another.
#[kani::proof]
#[kani::unwind(6)]
fn a_new_report_has_its_own_folder() {
    let taken: [u32; 4] = kani::any();
    let number = free_number(&taken);
    assert!(!taken.contains(&number) && (1..=5).contains(&number));
}

/// The caption and the file of a picture are within its line, and end before the signs that close them.
#[kani::proof]
#[kani::unwind(11)]
fn a_picture_is_read_from_its_line() {
    let (line, length): ([u8; 9], usize) = (kani::any(), kani::any());
    kani::assume(length <= line.len());
    let line = &line[..length];
    if let Some((caption, file)) = picture_line(line) {
        assert!(caption.start <= caption.end && caption.end < file.start && file.start < file.end && file.end < line.len());
        // Each stands between ASCII signs, so no letter is cut in two.
        assert!(line[caption.start - 1] == b'[' && line[caption.end] == b']');
        assert!(matches!(line[file.start - 1], b'(' | b'<') && matches!(line[file.end], b')' | b'>'));
        assert!(!line[caption].contains(&b']') && !line[file].contains(&b')'));
    }
}

/// There is a link only for what Tau Cloud has, and what the person is asked to turn on is off.
#[kani::proof]
fn a_link_needs_the_cloud() {
    let (elsewhere, kept, signed_in, syncing): (bool, bool, bool, bool) = (kani::any(), kani::any(), kani::any(), kani::any());
    match report_link(elsewhere, kept, signed_in, syncing) {
        ReportLink::Ready => assert!(kept && !elsewhere),
        ReportLink::SignIn => assert!(!signed_in && !kept && !elsewhere),
        ReportLink::Syncing => assert!(signed_in && !syncing && !kept && !elsewhere),
        ReportLink::Elsewhere => assert!(elsewhere || (signed_in && syncing)),
    }
}
