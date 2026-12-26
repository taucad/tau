use crate::protocol::*;

#[path = "../../src/codec.rs"]
mod codec;

/// Every group but the last takes at least two operands and at most four. So each level of a
/// long boolean is at most about half the one below it, and the folding ends.
#[kani::proof]
fn boolean_groups_have_two_to_four_operands() {
    let (size, last): (u32, u8) = (kani::any(), kani::any());
    if !joins_group(size, last) {
        assert!(size >= 2);
    }
    if joins_group(size, last) {
        assert!(size < 4);
    }
}

fn any_save_event() -> SaveEvent {
    match kani::any::<u8>() % 3 {
        0 => SaveEvent::Built { shapes: kani::any() },
        1 => SaveEvent::Quiet,
        _ => SaveEvent::ShapeFailed,
    }
}

/// A build reaches the disk only after every shape it names, and never after one failed.
/// `outstanding` follows the shapes independently of the machine; `failed` is whether one was
/// lost since the last build.
#[kani::proof]
fn a_saved_build_has_all_its_shapes() {
    let state = SaveState { shapes: kani::any(), build: kani::any() };
    let (mut outstanding, mut failed): (u32, bool) = (kani::any(), kani::any());
    let holds = |s: &SaveState, outstanding: u32, failed: bool| s.shapes == outstanding && !(failed && s.build);
    kani::assume(holds(&state, outstanding, failed));
    let event = any_save_event();
    let (next, effect) = save_step(state, event);
    if effect == SaveEffect::WriteBuild {
        assert!(outstanding == 0 && !failed);
    }
    match event {
        SaveEvent::Built { shapes } => (outstanding, failed) = (shapes, false),
        SaveEvent::ShapeFailed => failed = true,
        SaveEvent::Quiet => {}
    }
    if effect == SaveEffect::WriteShape {
        outstanding -= 1;
    }
    assert!(holds(&next, outstanding, failed));
}

/// Quiet moments finish the work: each one either writes something and leaves less to do, or
/// there was nothing left.
#[kani::proof]
fn saving_ends() {
    let state = SaveState { shapes: kani::any(), build: kani::any() };
    let left = |s: &SaveState| u64::from(s.shapes) + u64::from(s.build);
    let (next, effect) = save_step(state, SaveEvent::Quiet);
    if effect == SaveEffect::None {
        assert!(left(&state) == 0 && next == state);
    } else {
        assert!(left(&next) == left(&state) - 1);
    }
}

/// What is kept never passes the budget, whatever the sizes, by induction over the files.
#[kani::proof]
fn stored_geometry_fits_its_budget() {
    let (total, size, budget): (u64, u64, u64) = (kani::any(), kani::any(), kani::any());
    kani::assume(total <= budget);
    let next = keep_stored(total, size, budget).unwrap_or(total);
    assert!(next <= budget);
}

#[kani::proof]
fn stored_geometry_is_a_small_share_of_the_disk() {
    let (free, ours): (u64, u64) = (kani::any(), kani::any());
    let budget = storage_budget(free, ours);
    assert!(budget <= 1 << 30);
    assert!(u128::from(budget) * 10 <= u128::from(free) + u128::from(ours));
}

/// Any bytes at all can be read as a list, a text or an option without a panic, and a length
/// never asks for more memory than the bytes that are there.
#[kani::proof]
#[kani::unwind(3)]
fn damaged_files_are_refused_safely() {
    let bytes: [u8; 20] = kani::any();
    let length: usize = kani::any();
    kani::assume(length <= bytes.len());
    let mut reader = codec::Reader(&bytes[..length]);
    let least: usize = kani::any();
    kani::assume(least > 0);
    if let Some(count) = reader.count(least) {
        assert!(count <= reader.0.len());
    }
    let _ = reader.option(codec::Reader::u32);
    let _ = reader.array::<32>();
    if let Some(taken) = reader.bytes() {
        assert!(taken.len() <= length);
    }
}
