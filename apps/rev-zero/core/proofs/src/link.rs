use crate::any_below;
use crate::protocol::*;

/// A link is taken apart without loss: its parts, put together again, are the same text. So a version has one spelling
/// and nothing in a link is overlooked. Longer numbers, names and folders add only more of the same letters.
#[kani::proof]
#[kani::unwind(12)]
fn a_link_is_its_parts() {
    const DIGITS: usize = 3;
    let bytes: [u8; 10] = kani::any();
    let text = &bytes[..any_below(11)];
    let Some(LinkParts { repository, version, folder }) = link_parts(text, LinkHost::GitHub, DIGITS) else { return };
    let dot = repository.len();
    assert!(dot > 0 && repository[0] != b'0' && text[dot] == b'.' && version.len() == DIGITS);
    // Each is a piece of the text, where it should be, and the last one ends it.
    assert!(core::ptr::eq(repository.as_ptr(), &text[0]) && core::ptr::eq(version.as_ptr(), &text[dot + 1]));
    let end = dot + 1 + DIGITS;
    if folder.is_empty() {
        assert!(text.len() == end);
    } else {
        assert!(text[end] == b'.' && core::ptr::eq(folder.as_ptr(), &text[end + 1]) && text.len() == end + 1 + folder.len());
    }
    assert!(repository[any_below(dot)].is_ascii_digit());
    let digit = version[any_below(DIGITS)];
    assert!(digit.is_ascii_digit() || (b'a'..=b'f').contains(&digit));
}

/// The same for a project kept in Tau, whose id has one length and no letter that means something in a link.
#[kani::proof]
#[kani::unwind(36)]
fn a_link_to_tau_is_its_parts() {
    const DIGITS: usize = 3;
    let bytes: [u8; PROJECT_BYTES + 6] = kani::any();
    let text = &bytes[..any_below(PROJECT_BYTES + 7)];
    let Some(LinkParts { repository, version, folder }) = link_parts(text, LinkHost::Tau, DIGITS) else { return };
    assert!(repository.len() == PROJECT_BYTES && repository.starts_with(b"proj_"));
    assert!(core::ptr::eq(repository.as_ptr(), &text[0]) && text[PROJECT_BYTES] == b'.');
    assert!(core::ptr::eq(version.as_ptr(), &text[PROJECT_BYTES + 1]) && version.len() == DIGITS);
    let end = PROJECT_BYTES + 1 + DIGITS;
    assert!(if folder.is_empty() { text.len() == end } else { text[end] == b'.' && text.len() == end + 1 + folder.len() });
    let letter = repository[any_below(PROJECT_BYTES)];
    assert!(letter.is_ascii_alphanumeric() || letter == b'_');
}

/// An object in Tau's answer lies inside the answer, and its head is spelt as Git hashes it. Each takes some bytes, so
/// reading one after another ends.
#[kani::proof]
#[kani::unwind(12)]
fn an_object_lies_in_its_answer() {
    let bytes: [u8; 20] = kani::any();
    let answer = &bytes[..any_below(21)];
    let Some((kind, start, end)) = framed(answer) else { return };
    assert!(0 < start && start <= end && end <= answer.len() && answer[start - 1] == 0);
    let first = if kind == FramedKind::Commit { 7 } else { 5 };
    assert!(answer[first - 1] == b' ');
    let (mut length, mut at) = (0, first);
    while at < start - 1 {
        assert!(answer[at].is_ascii_digit());
        length = length * 10 + usize::from(answer[at] - b'0');
        at += 1;
    }
    assert!(length == end - start && (answer[first] != b'0' || start == first + 2));
}

/// Of the longest numbers only those are taken that the web can hold.
#[kani::proof]
#[kani::unwind(20)]
fn no_repository_is_too_large_for_the_web() {
    let mut text = [b'0'; 18];
    let digits: [u8; 16] = kani::any();
    text[..16].copy_from_slice(&digits);
    text[16] = b'.';
    if let Some(parts) = link_parts(&text, LinkHost::GitHub, 1) {
        let mut number = 0u64;
        for digit in parts.repository {
            number = number * 10 + u64::from(digit - b'0');
        }
        assert!(number < 1 << 53);
    }
}

/// Bytes written as letters come back the same.
#[kani::proof]
#[kani::unwind(5)]
fn a_folder_survives_its_letters() {
    let bytes: [u8; 3] = kani::any();
    let count = 1 + any_below(3);
    let letters = folder_letters(&bytes[..count]);
    let Some((read, length)) = folder_bytes(&letters[..count + 1]) else { panic!() };
    assert!(length == count);
    let at = any_below(count);
    assert!(read[at] == bytes[at]);
}

/// Letters that are read are the ones that would be written, so no folder has two spellings.
#[kani::proof]
#[kani::unwind(5)]
fn a_folder_has_one_spelling() {
    let letters: [u8; 4] = kani::any();
    let given = &letters[..any_below(5)];
    if let Some((bytes, count)) = folder_bytes(given) {
        assert!(count + 1 == given.len() && count >= 1);
        let written = folder_letters(&bytes[..count]);
        let at = any_below(given.len());
        assert!(written[at] == given[at]);
    }
}

/// A path that passes has a name in every part, and none of them is `.` or `..`.
#[kani::proof]
#[kani::unwind(10)]
fn a_path_from_a_link_stays_inside() {
    let bytes: [u8; 8] = kani::any();
    let path = &bytes[..any_below(9)];
    kani::assume(stays_inside(path));
    assert!(!path.is_empty());
    // Any name in it: from its start to its end.
    let from = any_below(path.len());
    kani::assume(from == 0 || path[from - 1] == b'/');
    let mut end = from;
    while end < path.len() && path[end] != b'/' {
        assert!(path[end] > 31 && path[end] != 127 && path[end] != b'\\');
        end += 1;
    }
    let name = &path[from..end];
    assert!(!name.is_empty() && name != b"." && name != b"..");
    assert!(end < path.len() || path[path.len() - 1] != b'/');
}

fn any_walk() -> LinkWalk {
    let walk = LinkWalk { files: kani::any(), folders: kani::any() };
    kani::assume(walk.files <= LINK_FILES && walk.folders <= LINK_FOLDERS);
    walk
}

/// What is taken stays inside the project, leads nowhere else, is not the app's own, and never passes the limits. Each
/// step takes one more of a limited number, so the walk ends.
#[kani::proof]
#[kani::unwind(8)]
fn only_the_model_is_taken() {
    let walk = any_walk();
    let entry = match kani::any::<u8>() % 3 {
        0 => LinkEntry::Folder,
        1 => LinkEntry::File,
        _ => LinkEntry::Elsewhere,
    };
    let bytes: [u8; 6] = kani::any();
    let path = &bytes[..any_below(7)];
    let is_private = kani::any();
    match link_step(walk, entry, path, is_private) {
        LinkStep::Take(next) => {
            assert!(stays_inside(path) && !is_private && entry != LinkEntry::Elsewhere);
            assert!(next.files <= LINK_FILES && next.folders <= LINK_FOLDERS);
            assert!(next.files + next.folders == walk.files + walk.folders + 1);
        }
        LinkStep::Skip => assert!(is_private),
        LinkStep::Refuse(LinkRefusal::Unsafe) => assert!(!stays_inside(path)),
        LinkStep::Refuse(LinkRefusal::Elsewhere) => assert!(entry == LinkEntry::Elsewhere),
        LinkStep::Refuse(LinkRefusal::TooMany) => assert!(walk.files == LINK_FILES || walk.folders == LINK_FOLDERS),
    }
}
