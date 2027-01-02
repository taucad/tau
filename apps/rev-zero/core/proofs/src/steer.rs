//! A value under a hand: the picture has the newest one at every moment, and no value ever waits behind another.
//!
//! What went wrong before is the first harness. Every value that the finger passed went to the scene, each behind the last, and the
//! picture had what was built. So the picture was as many builds behind as the finger had made steps, and went on by itself after
//! the finger had left.
//!
//! The model around the rule is a hand, a scene that answers in its own time, a worker that builds when it can, and a picture. Values
//! are numbers, and the newest is always a new one. The scene, the worker and everybody else who changes the value do what they
//! like, in any order. Assumed is that the scene keeps the order in which it is asked, that it answers each value, and that the
//! newest it was asked for is what it builds in the end (`specs/scene/`).

use crate::protocol::*;

fn any_steer() -> Steer {
    Steer { is_held: kani::any(), only_moves: kani::any(), waits: kani::any(), asked: kani::any() }
}

fn any_event() -> SteerEvent {
    match kani::any::<u8>() % 4 {
        0 => SteerEvent::Took { only_moves: kani::any() },
        1 => SteerEvent::Moved,
        2 => SteerEvent::Answered,
        _ => SteerEvent::Lifted,
    }
}

/// Everything there is, each with the value that it has.
#[derive(Clone, Copy)]
struct World {
    steer: Steer,
    /// What the slider and the words beside the finger say.
    said: u32,
    /// What a hand gave and nobody has changed since (`steer_keeps`).
    given: Option<u32>,
    /// The newest that the scene was asked for.
    sent: u32,
    /// The value that the model on the screen was built with.
    built: u32,
}

impl World {
    /// What the picture has: what the hand gave, over whatever was built (`posing.rs`).
    fn picture(&self) -> u32 {
        self.given.unwrap_or(self.built)
    }

    /// What is so at every moment.
    fn holds(&self) -> bool {
        // What is not sent waits, and nothing waits once the hand has gone.
        let is_kept = self.sent == self.said || self.steer.waits;
        let is_over = self.steer.is_held || !self.steer.waits;
        // A value that a hand has is what it gave, as soon as it gave one.
        let is_given = self.given.is_none_or(|given| given == self.said);
        let waits_only_held = !self.steer.waits || self.given.is_some();
        is_kept && is_over && is_given && waits_only_held
    }

    fn step(mut self, event: SteerEvent) -> Self {
        if event == SteerEvent::Moved && self.steer.is_held {
            self.said = kani::any();
            self.given = Some(self.said);
        }
        let step = steer_step(self.steer, event);
        if step.sends {
            self.sent = self.said;
        }
        self.steer = step.steer;
        self
    }

    /// Somebody else changes the value: an undo, a reset, an agent. The app lifts the hand first.
    fn changed(self) -> Self {
        let mut next = self.step(SteerEvent::Lifted);
        let value = kani::any();
        next.given = next.given.filter(|given| steer_keeps(false, *given == value));
        (next.said, next.sent) = (value, value);
        next
    }
}

fn any_world() -> World {
    let world = World { steer: any_steer(), said: kani::any(), given: kani::any(), sent: kani::any(), built: kani::any() };
    kani::assume(world.holds());
    world
}

/// The rule as it was: every value is sent, behind all that are not answered. With it a value waits behind another.
#[kani::proof]
#[kani::should_panic]
fn a_row_of_values_is_what_went_wrong() {
    let mut asked: u32 = 0;
    for _ in 0..3 {
        // The hand moves on, and the scene may or may not have answered meanwhile.
        asked += 1;
        if kani::any() {
            asked -= 1;
        }
        assert!(asked <= 1);
    }
}

#[kani::proof]
fn all_that_is_said_holds_at_every_moment() {
    let start = World { steer: steer_initial(), said: 7, given: None, sent: 7, built: kani::any() };
    assert!(start.holds());
    assert!(any_world().step(any_event()).holds());
    assert!(any_world().changed().holds());
    // A build that arrives, whenever it does and with whatever value.
    let world = World { built: kani::any(), ..any_world() };
    assert!(world.holds());
}

/// The part is where the hand has it in the same step in which the hand moves, whatever was built, and a build that arrives moves
/// nothing.
#[kani::proof]
fn the_picture_never_waits() {
    let mut world = any_world();
    kani::assume(world.steer.is_held);
    world = world.step(SteerEvent::Moved);
    assert!(world.picture() == world.said);
    // Until the value is changed by somebody else, also after the hand has gone.
    let event = any_event();
    let after = World { built: kani::any(), ..world }.step(event);
    assert!(after.picture() == after.said);
}

/// The scene has one value at a time to answer while a hand has it, and the last one besides when it lifts.
#[kani::proof]
fn no_value_waits_behind_another() {
    let steer = any_world().steer;
    let step = steer_step(steer, any_event());
    assert!(!step.sends || step.lifts || step.steer.asked == 1);
    assert!(step.steer.asked <= steer.asked.saturating_add(1));
    // What only moves parts is not sent at all before the hand lifts.
    assert!(!(step.sends && step.steer.is_held && step.steer.only_moves));
}

/// The value that the hand left is the value that is sent last, and the lifting comes after it.
#[kani::proof]
fn the_last_value_is_never_lost() {
    let world = any_world();
    let step = steer_step(world.steer, SteerEvent::Lifted);
    let after = world.step(SteerEvent::Lifted);
    assert!(after.sent == after.said && !after.steer.waits && !after.steer.is_held);
    assert!(step.lifts == world.steer.is_held);
    assert!(step.sends == world.steer.waits || !world.steer.is_held);
}

/// While the hand rests, the scene comes to what it holds, where that has to be built.
#[kani::proof]
fn a_hand_that_rests_is_caught_up_with() {
    let world = any_world();
    kani::assume(world.steer.is_held && !world.steer.only_moves && world.steer.asked == 1);
    let after = world.step(SteerEvent::Answered);
    assert!(after.sent == after.said);
}

/// While a value has not reached the scene, or a hand has it, the picture does not go by the scene.
#[kani::proof]
fn the_scene_alone_is_drawn_only_when_it_has_all() {
    let (is_held, is_built): (bool, bool) = (kani::any(), kani::any());
    let since: u32 = kani::any();
    let rests = steer_rests(is_held, since, is_built);
    assert!(!rests || (is_built && !is_held && since >= STEER_REST));
    // And it always comes to that, or a model at rest would be worked out for ever.
    assert!(is_held || !is_built || steer_rests(is_held, u32::MAX, is_built));
}

/// A joint goes from the finger to its round number without a jump, never back, and is there when the picture goes by the scene.
#[kani::proof]
fn a_joint_comes_to_rest() {
    let (since, later): (u32, u32) = (kani::any(), kani::any());
    kani::assume(since <= later);
    assert!(steer_left(0) == 1_000);
    assert!(steer_left(later) <= steer_left(since) && steer_left(since) <= 1_000);
    assert!(since < STEER_REST || steer_left(since) == 0);
    // In a picture of a 60 Hz screen it goes an eighth of the way at most.
    assert!(steer_left(since) - steer_left(since.saturating_add(16)) <= 125);
}
