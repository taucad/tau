//! Nothing that the app was asked to save is lost while the app runs, whatever the disk refuses and for however long.

use crate::protocol::*;

/// One thing that is saved, with the disk and the app round it. A version is a number that stands for its contents.
#[derive(Clone, Copy)]
struct World {
    state: Keeping,
    /// The newest that the app was asked to save.
    asked: u32,
    /// What the app holds.
    held: Option<u32>,
    disk: u32,
    /// A timer runs that will try again.
    waits: bool,
    is_deleted: bool,
}

/// What a reader gets.
fn read(world: &World) -> u32 {
    world.held.unwrap_or(world.disk)
}

/// Between any two events, which the store's actor takes one at a time.
fn is_sound(world: &World) -> bool {
    world.is_deleted && !world.state.owed && world.held.is_none()
        || if world.state.owed {
            world.held == Some(world.asked) && world.waits
        } else {
            world.held.is_none() && world.disk == world.asked
        }
}

/// As `ProjectStore.take` does it: from one event to the point where it waits for the next. The disk answers as it likes.
fn take(world: &mut World, event: KeepEvent) {
    let mut event = event;
    // An event, the write it leads to and the answer to that.
    for _ in 0..2 {
        let step = keep_step(world.state, event);
        world.state = step.next;
        match step.effect {
            KeepEffect::LetGo => {
                (world.held, world.waits) = (None, false);
                return;
            }
            KeepEffect::Wait { seconds } => {
                assert!(1 <= seconds && seconds <= LONGEST_WAIT);
                world.waits = true;
                return;
            }
            KeepEffect::Write => {
                // The app has something to write.
                let held = world.held.unwrap();
                event = if kani::any() {
                    world.disk = held;
                    KeepEvent::Written
                } else {
                    KeepEvent::Refused
                };
            }
        }
    }
    // It comes to rest after one write.
    assert!(false);
}

fn any_world() -> World {
    let world = World {
        state: kani::any(),
        asked: kani::any(),
        held: kani::any(),
        disk: kani::any(),
        waits: kani::any(),
        is_deleted: kani::any(),
    };
    kani::assume(is_sound(&world));
    world
}

/// From any sound state every event leads to a sound one. A sound one has the newest on the disk, or holds it and will try
/// again, and gives it to whoever reads. The app begins sound, with nothing owed, so this is so after any number of saves,
/// refusals and tries.
#[kani::proof]
#[kani::unwind(4)]
fn what_was_asked_for_is_kept_until_it_is_written() {
    let first: u32 = kani::any();
    assert!(is_sound(&World { state: keep_initial(), asked: first, held: None, disk: first, waits: false, is_deleted: false }));

    let mut world = any_world();
    match kani::any::<u8>() {
        0 => {
            world.asked = kani::any();
            world.held = Some(world.asked);
            world.is_deleted = false;
            take(&mut world, KeepEvent::Asked);
        }
        1 => take(&mut world, KeepEvent::Again),
        _ => {
            world.is_deleted = true;
            take(&mut world, KeepEvent::Gone);
            // Nothing is left that could bring it back.
            assert!(world.held.is_none() && !world.waits);
        }
    }
    assert!(is_sound(&world));
    assert!(world.is_deleted || read(&world) == world.asked);
    kani::cover!(world.state.owed);
    kani::cover!(!world.state.owed && !world.is_deleted);
}

/// As soon as the disk takes something, the next try leaves nothing owed.
#[kani::proof]
fn a_try_that_succeeds_ends_it() {
    let state: Keeping = kani::any();
    kani::assume(state.owed);
    let tried = keep_step(state, KeepEvent::Again);
    assert!(tried.effect == KeepEffect::Write);
    let done = keep_step(tried.next, KeepEvent::Written);
    assert!(done.next == keep_initial() && done.effect == KeepEffect::LetGo);
}

/// The waits grow and never pass the longest one.
#[kani::proof]
fn it_does_not_try_all_the_time() {
    let state: Keeping = kani::any();
    kani::assume(state.owed);
    let first = keep_step(state, KeepEvent::Refused);
    let second = keep_step(first.next, KeepEvent::Refused);
    let (KeepEffect::Wait { seconds: one }, KeepEffect::Wait { seconds: other }) = (first.effect, second.effect) else {
        panic!("a refusal has to be followed by a wait")
    };
    assert!(1 <= one && one <= other && other <= LONGEST_WAIT);
}

/// An agent goes on only when all that it was told is on the disk.
#[kani::proof]
fn no_agent_acts_on_what_is_not_written() {
    let (told, disk, written): (u32, u32, u32) = kani::any();
    let is_written: bool = kani::any();
    // What was written is on the disk, and there is something newer unless it is all that was told.
    kani::assume(!is_written || disk == written);
    if agents_go_on(is_written, told != written) {
        assert!(disk == told);
    }
}

/// What nobody could read is still there after the file is written: in its place, or aside.
#[kani::proof]
fn what_cannot_be_read_is_not_written_over() {
    let (is_there, is_read): (bool, bool) = kani::any();
    let is_lost = is_there && !is_read && may_write_over(is_there, is_read);
    assert!(!is_lost);
    // A file that is new or was read is not set aside for nothing.
    assert!(may_write_over(false, is_read) && may_write_over(is_there, true));
}

/// A secret that was there is there at every moment, as it was or as it is to be, whatever the Keychain answers.
#[kani::proof]
#[kani::unwind(4)]
fn a_secret_is_never_gone() {
    let before: Option<u8> = kani::any();
    let new: u8 = kani::any();
    let mut kept = before;
    let mut was_missing = None;
    let mut is_done = false;
    for _ in 0..3 {
        let takes: bool = kani::any();
        match secret_write(was_missing) {
            SecretWrite::Replace if takes && kept.is_some() => (kept, is_done) = (Some(new), true),
            // It says that there is none only when there is none.
            SecretWrite::Replace => was_missing = Some(kept.is_none() && kani::any()),
            SecretWrite::Add if takes => {
                assert!(kept.is_none());
                (kept, is_done) = (Some(new), true);
            }
            SecretWrite::Add | SecretWrite::GiveUp => break,
        }
        assert!(before.is_none() || kept.is_some());
        if is_done {
            break;
        }
    }
    assert!(kept == before || kept == Some(new));
    assert!(!is_done || kept == Some(new));
}
