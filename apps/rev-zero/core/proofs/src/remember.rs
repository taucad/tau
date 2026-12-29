//! What is to be kept in the project memory is never lost to make room.

use crate::protocol::*;

fn is_kept(kept: u32, place: u32) -> bool {
    kept >> place & 1 == 1
}

/// Only what may go goes, it is the oldest of that, and nothing goes while there is room.
#[kani::proof]
fn the_oldest_that_may_go_makes_room() {
    let (count, kept): (u32, u32) = kani::any();
    kani::assume(count <= MOST_REMEMBERED);
    match memory_room(count, kept) {
        MemoryRoom::Free => assert!(count < MOST_REMEMBERED),
        MemoryRoom::Drops { place } => {
            assert!(count == MOST_REMEMBERED && place < count && !is_kept(kept, place));
            let older: u32 = kani::any();
            kani::assume(older < place);
            assert!(is_kept(kept, older));
        }
        MemoryRoom::Full => {
            let any: u32 = kani::any();
            kani::assume(any < count);
            assert!(count == MOST_REMEMBERED && is_kept(kept, any));
        }
    }
}

/// From any memory that is not too long, one more entry leaves it so. It begins empty, so it never is.
#[kani::proof]
fn the_memory_never_grows_too_long() {
    let (count, kept): (u32, u32) = kani::any();
    kani::assume(count <= MOST_REMEMBERED);
    let after = match memory_room(count, kept) {
        MemoryRoom::Free => count + 1,
        MemoryRoom::Drops { .. } | MemoryRoom::Full => count,
    };
    assert!(after <= MOST_REMEMBERED);
}
