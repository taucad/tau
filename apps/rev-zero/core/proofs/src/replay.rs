//! No supplier refuses a conversation for its form, or for what a model thought in it.
//!
//! The suppliers are modelled here from what they document and what was seen of them
//! (`docs/research/provider-reasoning-replay-contract.md`). That they still do this is assumed. So is that two different
//! conversations never have the same digest.

use crate::protocol::*;

/// One place in a conversation, as it was when a later answer was made and as it is now.
///
/// `digest` covers the model, the instructions, the tools and all words before the place, but no thoughts.
/// `thought` is the last thought before it that was sent, which a supplier ties the next one to.
#[derive(Clone, Copy, kani::Arbitrary)]
struct Place {
    digest: u32,
    thought: u32,
}

/// Where the words before are the same, the same thoughts were sent. It holds at the start, where none were.
fn agrees(then: Place, now: Place) -> bool {
    then.digest != now.digest || then.thought == now.thought
}

/// The digests after one more message, which differ when anything before or in it does.
fn onward(then: u32, now: u32) -> (u32, u32) {
    let same_words: bool = kani::any();
    let next: (u32, u32) = kani::any();
    kani::assume((next.0 == next.1) == (then == now && same_words));
    next
}

/// A thought that is bound goes back only where all that it was made after is there again, the thoughts included. The step
/// is from any place to the next with any change to any message, so it holds for all conversations and all orders of events.
#[kani::proof]
fn a_bound_thought_is_sent_only_after_what_it_was_made_after() {
    let (then, now): (Place, Place) = kani::any();
    kani::assume(agrees(then, now));
    // A thought stands here, made after `made`. The model is part of the digest.
    let (made, thought, whole, needed): (Place, u32, bool, bool) = kani::any();
    kani::assume(agrees(made, then) && agrees(made, now));
    let sent = |place: Place| {
        let fits = made.digest == place.digest;
        let same_model = fits || kani::any();
        let sent = replay_thought(ThoughtKind::Bound, same_model, fits, whole, needed) == Replayed::Sent;
        // The supplier's own check.
        assert!(!sent || (whole && same_model && place.digest == made.digest && place.thought == made.thought));
        // Nothing is lost without need.
        assert!(sent || !whole || !fits);
        if sent { thought } else { place.thought }
    };
    let (before, after) = (sent(then), sent(now));
    let digests = onward(then.digest, now.digest);
    assert!(agrees(Place { digest: digests.0, thought: before }, Place { digest: digests.1, thought: after }));
}

/// Google refuses a mark that is not its own, and a call without one where it needs one.
#[kani::proof]
fn every_call_that_needs_a_mark_has_one() {
    let (same_model, fits, whole, needed): (bool, bool, bool, bool) = kani::any();
    let mark = replay_thought(ThoughtKind::Marked, same_model, fits, whole, needed);
    assert!(!needed || mark != Replayed::LeftOut);
    assert!(mark != Replayed::Sent || (same_model && whole));
}

/// The open models keep what they thought through every change, and get nothing of another's.
#[kani::proof]
fn plain_thoughts_stay_with_their_model() {
    let (same_model, fits, needed): (bool, bool, bool) = kani::any();
    assert!((replay_thought(ThoughtKind::Plain, same_model, fits, true, needed) == Replayed::Sent) == same_model);
}

/// Only Google knows the stand-in.
#[kani::proof]
fn only_marks_have_a_stand_in() {
    let (kind, same_model, fits, whole, needed): (ThoughtKind, bool, bool, bool, bool) = kani::any();
    assert!(kind == ThoughtKind::Marked || replay_thought(kind, same_model, fits, whole, needed) != Replayed::StandIn);
}

/// What a supplier has read of a conversation. It follows any one call of any one name, so what holds for it holds for all.
#[derive(Clone, Copy, kani::Arbitrary)]
struct Read {
    last: Spoke,
    /// The call that is followed.
    call: CallStands,
}

/// A call waits only while the model that made it spoke last.
fn holds(read: Read) -> bool {
    read.call != CallStands::Waits || read.last == Spoke::ModelWaits
}

/// The app's results come right after the calls.
fn filled(mut read: Read, next: Speaks) -> Read {
    match replay_fill(read.last, next) {
        Fill::Nothing => {}
        Fill::Results => {
            assert!(read.last == Spoke::ModelWaits);
            read = Read { last: Spoke::Person, call: if read.call == CallStands::Waits { CallStands::Answered } else { read.call } };
        }
        Fill::Words => {
            assert!(read.last != Spoke::ModelWaits);
            read.last = Spoke::Person;
        }
    }
    read
}

#[kani::proof]
fn a_conversation_begins_in_order() {
    assert!(holds(Read { last: Spoke::Nobody, call: CallStands::Unknown }));
}

/// Any message in any order leads to a conversation that every supplier takes, and that can go on.
#[kani::proof]
fn what_is_sent_is_always_in_order() {
    let mut read: Read = kani::any();
    kani::assume(holds(read));
    let next: Speaks = kani::any();
    if next == Speaks::Person {
        // The results that came are read first, in any number, and with them those of calls that are gone.
        if kani::any() {
            let kept = replay_keeps_result(read.call);
            // A supplier refuses a result that no call waits for.
            assert!(!kept || (read.call == CallStands::Waits && read.last == Spoke::ModelWaits));
            if kept {
                read.call = CallStands::Answered;
                if kani::any() {
                    read.last = Spoke::Person;
                }
            }
            // The same result once more.
            assert!(!replay_keeps_result(read.call));
        }
    }
    read = filled(read, next);
    // Suppliers refuse words after a call without its result.
    assert!(read.call != CallStands::Waits && read.last != Spoke::ModelWaits);
    match next {
        Speaks::Person => read.last = Spoke::Person,
        Speaks::Model => {
            // They refuse a conversation that the model begins.
            assert!(read.last != Spoke::Nobody);
            let (is_this, others): (bool, bool) = kani::any();
            if is_this {
                // A name that is taken is not used again. The new one is counted, so it is free.
                let (same_model, is_empty): (bool, bool) = kani::any();
                if replay_keeps_name(same_model, read.call, is_empty) {
                    assert!(read.call == CallStands::Unknown && same_model && !is_empty);
                    read.call = CallStands::Waits;
                }
            }
            read.last = if others || read.call == CallStands::Waits { Spoke::ModelWaits } else { Spoke::Model };
        }
        // They refuse one that ends with the model's own words, as if it were to go on in the middle of them.
        Speaks::End => assert!(read.last == Spoke::Person),
    }
    assert!(holds(read));
}

/// An answer never ends in a thought, loses nothing that was said or called, and is empty only when it held thoughts alone.
/// For up to six blocks; each more repeats the same step.
#[kani::proof]
#[kani::unwind(8)]
fn an_answer_ends_in_what_was_said() {
    let thoughts: [bool; 6] = kani::any();
    let count: usize = kani::any_where(|count| *count <= 6);
    let kept = replay_ends(thoughts[..count].iter().copied());
    assert!(kept <= count && (kept == 0 || !thoughts[kept - 1]));
    for place in kept..count {
        assert!(thoughts[place]);
    }
}

/// In the turn that goes on, each answer with a call has exactly one that needs a mark, its first. No earlier turn has any.
#[kani::proof]
#[kani::unwind(6)]
fn one_call_of_an_answer_needs_a_mark() {
    let (place, turn, first): (usize, Option<usize>, Option<usize>) = kani::any();
    kani::assume(first.is_none_or(|first| first < 4));
    let needed = (0..4).filter(|block| replay_needs_mark(place, turn, *block, first)).count();
    let goes_on = turn.is_none_or(|turn| place > turn);
    assert!(needed == usize::from(goes_on && first.is_some()));
    assert!(first.is_none_or(|first| replay_needs_mark(place, turn, first, Some(first)) == goes_on));
}
