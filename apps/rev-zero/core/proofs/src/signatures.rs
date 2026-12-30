//! Nothing is signed that GitHub would not recognize, and a device that was removed never comes back with its old keys.

use crate::protocol::*;

fn any_mark() -> Option<GitHubMark> {
    match kani::any::<u8>() % 5 {
        0 => Some(GitHubMark::On),
        1 => Some(GitHubMark::Permission),
        2 => Some(GitHubMark::Address),
        3 => Some(GitHubMark::Deleted),
        _ => None,
    }
}

/// Three lines, each more repeats the step. A removal wins wherever it stands, and only a device without a line is absent.
#[kani::proof]
#[kani::unwind(5)]
fn a_removed_device_starts_over() {
    let lines: [bool; 3] = kani::any();
    let count: usize = kani::any();
    kani::assume(count <= 3);
    let lines = &lines[..count];
    let standing = standing_among(lines.iter().copied());
    assert!((standing == DeviceStanding::Removed) == lines.iter().any(|removed| *removed));
    assert!((standing == DeviceStanding::Absent) == lines.is_empty());
    let join = device_join(standing);
    assert!((join == DeviceJoin::StartOver) == (standing == DeviceStanding::Removed));
    assert!((join == DeviceJoin::Stay) == (standing == DeviceStanding::Listed));
}

/// A change is signed only where GitHub has the key and knows the address, and never without a key.
#[kani::proof]
fn only_a_known_signature_is_sent() {
    let (mark, has_key) = (any_mark(), kani::any());
    assert!(signs_for_github(mark, has_key) == (has_key && mark == Some(GitHubMark::On)));
}

/// Someone who came back without allowing it is not asked beside a project again, until the mark was on.
#[kani::proof]
fn the_person_is_asked_once() {
    let (mark, before, came_back) = (any_mark(), kani::any(), kani::any());
    let declined = has_declined_mark(mark, before, came_back);
    assert!(!came_back || !asks_for_mark(mark, declined));
    assert!(mark != Some(GitHubMark::On) || !declined);
    // Nothing else changes what they said.
    assert!(came_back || mark == Some(GitHubMark::On) || declined == before);
}

/// A key goes on only for the same person on the same place of the list.
#[kani::proof]
fn a_key_belongs_to_one_person_and_place() {
    let (person, device): (bool, bool) = kani::any();
    assert!(!account_key_fits(person, device) || (person && device));
}
