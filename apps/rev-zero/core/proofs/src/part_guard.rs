//! Paths of up to 14 bytes: `parts/own/` and four more.

use crate::any_below;
use crate::protocol::part_may_write;

const ROOM: usize = 14;

/// Whatever is written in capitals or not, nothing goes into `parts/` but beneath `parts/own/`.
#[kani::proof]
#[kani::unwind(16)]
fn copies_from_a_library_are_closed() {
    let bytes: [u8; ROOM] = kani::any();
    let path = &bytes[..any_below(ROOM + 1)];
    let mut small = bytes;
    small.make_ascii_lowercase();
    let small = &small[..path.len()];
    let inside = small == b"parts" || small.starts_with(b"parts/");
    if inside && part_may_write(path) {
        assert!(small.starts_with(b"parts/own/") && small.len() > 10);
    }
    if !inside {
        assert!(part_may_write(path));
    }
}

/// The person's own parts are theirs to write.
#[kani::proof]
#[kani::unwind(16)]
fn own_parts_are_open() {
    let mut path = *b"parts/own/????";
    let length = 1 + any_below(4);
    for at in 0..length {
        path[10 + at] = kani::any();
    }
    kani::assume(path[10] != b'/');
    assert!(part_may_write(&path[..10 + length]));
}
