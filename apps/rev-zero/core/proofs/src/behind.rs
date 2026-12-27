use crate::protocol::*;

fn any_held() -> Held {
    match kani::any::<u8>() % 4 {
        0 => Held::Nowhere,
        1 => Held::Arriving,
        2 => Held::Open,
        _ => Held::Closing,
    }
}

/// Work is only ever stopped for want of room, and nothing at rest keeps its memory.
#[kani::proof]
fn leaving_stops_work_only_without_room() {
    let (is_at_work, behind, available): (bool, u32, u64) = (kani::any(), kani::any(), kani::any());
    let leaves = way_to_leave(is_at_work, behind, available);
    assert!((leaves == Leaving::Close) == !is_at_work);
    if leaves == Leaving::Stop {
        assert!(behind >= MAXIMUM_BEHIND || available < ROOM_FOR_ONE_MORE);
    }
}

/// However often projects are left, there are never more behind than there may be.
#[kani::proof]
fn never_too_many_behind() {
    let behind: u32 = kani::any();
    kani::assume(behind <= MAXIMUM_BEHIND);
    let next = behind + u32::from(way_to_leave(kani::any(), behind, kani::any()) == Leaving::GoOn);
    assert!(next <= MAXIMUM_BEHIND);
}

/// There is one copy of a project in memory at most. The state is any that satisfies this, and each event is what the
/// app can do next.
#[kani::proof]
fn a_project_is_never_open_twice() {
    let held = any_held();
    let copies = u32::from(held != Held::Nowhere);
    let (next, after) = match kani::any::<u8>() % 4 {
        // Somebody opens it.
        0 => match way_to_open(held, kani::any()) {
            Opening::Load => (Held::Arriving, copies + 1),
            Opening::TakeBack => (Held::Open, copies),
            Opening::Wait | Opening::Refuse => (held, copies),
        },
        // It was read.
        1 if held == Held::Arriving => (Held::Open, copies),
        // Its work is over, or it is left.
        2 if held == Held::Open => (Held::Closing, copies),
        // It is saved, or could not be read.
        3 if held == Held::Closing || held == Held::Arriving => (Held::Nowhere, copies - 1),
        _ => (held, copies),
    };
    assert!(after <= 1);
    assert!(after == u32::from(next != Held::Nowhere));
}

/// The person always gets a project that is at work, and an assistant never takes it from another.
#[kani::proof]
fn only_the_person_takes_a_project_back() {
    assert!(way_to_open(Held::Open, true) == Opening::TakeBack);
    assert!(way_to_open(any_held(), false) != Opening::TakeBack);
}
