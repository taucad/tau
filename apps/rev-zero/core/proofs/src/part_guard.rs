//! `parts/` in capitals or not with two bytes behind it, `parts/own/` with two bytes behind it, and paths of up to six steps out of
//! the words that count.

use crate::any_below;
use crate::protocol::{part_copies_land, part_may_write, part_steps_may_write};

/// Whatever is written in capitals or not, nothing goes into `parts/`, and a folder whose name only begins like that is open.
#[kani::proof]
#[kani::unwind(10)]
fn copies_from_a_library_are_closed() {
    let mut path = *b"parts/??";
    for letter in &mut path[..5] {
        if kani::any() {
            letter.make_ascii_uppercase();
        }
    }
    for byte in &mut path[5..] {
        *byte = kani::any();
    }
    let may = part_may_write(&path, |_| false);
    if path[5] == b'/' {
        // There is no room for a part of the project's own, so what is open has gone up again.
        assert!(may == (path[6..] == *b".."));
    } else {
        assert!(may);
    }
}

/// The person's own parts are theirs to write.
#[kani::proof]
#[kani::unwind(14)]
fn own_parts_are_open() {
    let mut path = *b"parts/own/??";
    let length = 1 + any_below(2);
    for at in 0..length {
        path[10 + at] = kani::any();
        kani::assume(path[10 + at] != b'/' && path[10 + at] != b'.');
    }
    assert!(part_may_write(&path[..10 + length], |_| false));
}

const STEPS: usize = 6;
/// The words, in capitals or not. Those that name the same folder on a phone have the same number in `FOLDERS`.
const WORDS: [&[u8]; 9] = [b"", b".", b"..", b"parts", b"PaRtS", b"own", b"OWN", b"rev0", b"x"];
const FOLDERS: [u8; 9] = [0, 0, 0, 1, 1, 2, 2, 3, 4];

/// WH-K12: a path is closed exactly when it leads into `parts/` and not into a part of the project's own, when it leads through a
/// link, or when it leads out of the project. What it leads to is worked out here as a disk does it, one folder after the other.
#[kani::proof]
#[kani::unwind(9)]
fn a_path_is_closed_exactly_when_it_leads_into_a_copy_or_through_a_link() {
    let picked: [usize; STEPS] = std::array::from_fn(|_| any_below(WORDS.len()));
    let count = 1 + any_below(STEPS);
    let link = any_below(STEPS + 1);
    // Nought marks no link: the project's folder itself is none.
    let may = part_steps_may_write(picked[..count].iter().map(|word| WORDS[*word]), |steps| steps == link);

    let (mut inside, mut depth, mut left) = ([0_u8; STEPS], 0, false);
    for word in &picked[..count] {
        match *word {
            0 | 1 => {}
            2 if depth == 0 => left = true,
            2 => depth -= 1,
            _ if !left => {
                inside[depth] = FOLDERS[*word];
                depth += 1;
            }
            _ => {}
        }
    }
    let through_link = link > 0 && link <= depth;
    let in_parts = depth > 0 && inside[0] == 1;
    let own = depth > 2 && inside[1] == 2;
    assert!(may == !(left || through_link || in_parts && !own));
    kani::cover!(may && in_parts);
    kani::cover!(!may && !left && !through_link);
    kani::cover!(through_link && !in_parts);
}

/// Only an agent can be told no, and only for a copy that would not be whole.
#[kani::proof]
fn an_agent_leaves_copies_whole() {
    let (is_agents, whole): (bool, bool) = kani::any();
    assert!(part_copies_land(is_agents, whole) == (whole || !is_agents));
}
