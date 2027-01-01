//! Words come on the screen evenly: nothing that was seen goes back or gets weaker, nothing is seen outside of its bubble, no
//! picture is a jump, and it always comes to its end. Each holds for every state, so for answers of every length and for
//! words that arrive in any lumps.

use crate::protocol::pour::*;
use crate::protocol::{comes_in, holds_back, is_written};

fn any_pour() -> Pour {
    let pour: Pour = kani::any();
    kani::assume(pour.full <= pour.front && pour.speed <= FASTEST);
    pour
}

/// As `lines` in `reveal.rs` makes them. A way of 2^30 units is that of a million words, and no screen is so large.
fn any_line() -> Line {
    let line: Line = kani::any();
    kani::assume(line.length >= LEAST_LINE && line.length < 1 << 30 && line.start < 1 << 30);
    kani::assume(line.lead <= line.trail && line.trail - line.lead <= line.length && line.trail < 1 << 30);
    kani::assume(line.high < 1 << 30 && line.before < 1 << 30);
    line
}

fn is_in(small: Room, large: Room) -> bool {
    small.wide <= large.wide && small.high <= large.high
}

/// Nothing that was seen goes back, whatever arrives and however the lines are.
#[kani::proof]
#[kani::solver(cadical)]
fn words_never_go_back() {
    let pour = any_pour();
    let (gate, limit, time, still): (u32, u32, u32, bool) = kani::any();
    let next = pour_step(pour, gate, limit, time, still);
    assert!(next.front >= pour.front && next.full >= pour.full);
    assert!(next.full <= next.front && next.speed <= FASTEST);
    // And nothing is seen that has not arrived, or that the bubble has no room for.
    assert!(next.front == pour.front || (next.front <= limit && next.front <= gate));
}

/// No picture is a jump: the edge goes no further than its speed allows, and the speed grows only so much. It falls only as
/// less is left to show.
#[kani::proof]
#[kani::solver(cadical)]
fn no_picture_is_a_jump() {
    let pour = any_pour();
    let (gate, limit, time): (u32, u32, u32) = kani::any();
    let next = pour_step(pour, gate, limit, time, false);
    let time = time.min(LONGEST);
    let far = u64::from(next.front - pour.front);
    assert!(far <= 1 || far << SECOND <= u64::from(FASTEST) * u64::from(time));
    let more = u64::from(next.speed.saturating_sub(pour.speed));
    assert!(more <= 1 || more << SECOND <= u64::from(QUICKENS) * u64::from(time));
}

/// What is seen lies in its bubble, with every picture. `line` is the one that the front goes through, and `held` what the
/// bubble needs for all that was seen before.
#[kani::proof]
#[kani::solver(cadical)]
fn nothing_is_seen_outside_of_its_bubble() {
    let (pour, line, room, wanted) = (any_pour(), any_line(), kani::any(), kani::any());
    let (limit, time, still): (u32, u32, bool) = kani::any();
    kani::assume(line.start <= pour.front && pour.front < line.end());
    // At its start nothing of the line is seen, and what lines before it need is no more than it does.
    let held = if line.start < pour.front { line.holds(pour.front) } else { Room { wide: line.before, high: kani::any() } };
    kani::assume(held.high <= line.high);
    let next = room_step(room, wanted, held, time, still);
    assert!(is_in(held, next));
    let after = pour_step(pour, line.gate(next), limit, time, still);
    assert!(after.front <= line.end());
    if after.front > pour.front {
        assert!(is_in(line.holds(after.front), next));
        kani::cover!(after.front > line.start && pour.front == line.start);
    }
}

/// The bubble has grown to hold a line before the front comes to it. So the front meets no wall as long as the room keeps up.
#[kani::proof]
#[kani::solver(cadical)]
fn the_room_is_wanted_before_the_words() {
    let (line, next, place) = (any_line(), any_line(), kani::any());
    kani::assume(line.start <= place && place <= line.end());
    let some = kani::any::<bool>().then_some(next.high);
    let high = rises(line, some, place);
    assert!(high >= line.high);
    if let Some(next) = some {
        assert!(high <= line.high.max(next));
        assert!(place < line.end() || high >= next);
    }
    // Whoever has the wanted room may go to the place that it was wanted for.
    assert!(line.gate(Room { high, ..line.holds(place) }) >= place);
}

/// No bubble opens under another one before all words of that are there in full, and then it wants the room of its own. It does
/// not wait for ever, because with every picture more is there in full.
#[kani::proof]
#[kani::solver(cadical)]
fn no_empty_bubble_waits_below() {
    let (pour, last, next) = (any_pour(), any_line(), any_line());
    kani::assume(next.start == last.end());
    let high = opens(next.high, next.start, pour.full);
    assert!(high == 0 || strength(pour, last.end() - 1) == 1_000);
    assert!(pour.full < next.start || high == next.high);
    let (gate, limit, time, still) = kani::any();
    assert!(pour.full == pour.front || pour_step(pour, gate, limit, time, still).full > pour.full);
}

/// The way of a line is long enough for what it adds to the height, whatever stands in it. So a bubble grows by at most a
/// quarter of what the front goes.
#[kani::proof]
fn a_bubble_grows_no_faster_than_a_quarter_of_the_front() {
    let (width, rise): (u32, u32) = kani::any();
    kani::assume(width < 1 << 30 && rise < 1 << 28);
    let length = line_length(width, rise);
    assert!(length >= width && length / STEEPEST >= rise && length >= LEAST_LINE);
}

/// A side of the bubble goes towards the size that is wanted, never past it, never by more than what is left of it times the
/// part of the time that has passed, and gets there.
#[kani::proof]
#[kani::solver(cadical)]
fn a_bubble_settles() {
    let (size, wanted, time): (u32, u32, u32) = kani::any();
    kani::assume(time <= LONGEST);
    let next = settles(size, wanted, time);
    let (before, after) = (size.abs_diff(wanted), next.abs_diff(wanted));
    assert!((next >= size) == (wanted >= size) || next == size);
    assert!(after < before || before == 0);
    let step = u64::from(before - after);
    let slowly = (u64::from(ARRIVES) * u64::from(time)) >> SECOND;
    assert!(step <= slowly.max(1) || step << SECOND <= u64::from(before) * u64::from(SETTLES * time));
}

/// It comes to its end: as long as anything waits that may be shown, the front, the room or the last words get further with
/// every picture. Each is bounded, so there are only so many pictures.
#[kani::proof]
#[kani::solver(cadical)]
fn every_answer_comes_to_its_end() {
    let (pour, line, room) = (any_pour(), any_line(), kani::any::<Room>());
    let (limit, time, still, ahead): (u32, u32, bool, u32) = kani::any();
    kani::assume(line.start <= pour.front && pour.front < line.end());
    // The place that the room is wanted for lies before the front, or it is all there.
    let ahead = ahead.clamp(pour.front + 1, line.end());
    let wanted = Room { high: line.high, ..line.holds(ahead) };
    let next = room_step(room, wanted, Room { wide: 0, high: 0 }, time, still);
    let after = pour_step(pour, line.gate(next), limit, time, still);
    let is_waiting = pour.front < limit;
    let far = |room: Room| u64::from(room.wide.abs_diff(wanted.wide)) + u64::from(room.high.abs_diff(wanted.high));
    if is_waiting {
        assert!(after.front > pour.front || far(next) < far(room));
    }
    if !is_waiting && pour.full < pour.front {
        assert!(after.full > pour.full);
    }
    // At its end the front looks no further than the end, and more than nothing before it.
    let end = kani::any();
    let looks = looks_ahead(pour, end);
    assert!(looks <= end && (looks > pour.front || end <= pour.front));
}

/// What stands on the screen gets only stronger: the two edges go one way, and each of them makes no word weaker. For the
/// numbers between, `specs/stream/Fade.lean` proves it for all sizes.
#[kani::proof]
#[kani::solver(cadical)]
fn a_word_is_nothing_before_the_front_and_whole_behind_it() {
    let (pour, place): (Pour, u32) = (any_pour(), kani::any());
    let strong = strength(pour, place);
    assert!(strong <= 1_000);
    assert!(place >= pour.full || strong == 1_000);
    assert!(place < pour.front || strong == 0);
}

/// Words held back at the end of a line are only those that have just come, and what is seen already stays.
#[kani::proof]
fn only_the_end_is_held_back() {
    let (front, seen, end, held): (u32, u32, u32, bool) = kani::any();
    let limit = may_go(front, seen, end, held);
    assert!(limit <= end && (limit >= front || front > end));
    assert!(held || limit == end);
    assert!(!held || limit <= seen.saturating_sub(HELD) || limit == front || front > end);
}

/// The place that something else has left closes on the answer, is never lower than it, and goes.
#[kani::proof]
#[kani::solver(cadical)]
fn a_place_that_is_left_closes() {
    let (slot, bubbles, wanted, time, coming, still): (u32, u32, u32, u32, bool, bool) = kani::any();
    let next = slot_step(slot, bubbles, wanted, time, coming, still);
    assert!(next == 0 || (bubbles < next && next <= slot && !still));
    // It waits only for bubbles that are still on their way up to it, and then there is nothing left of it.
    assert!(next < slot || slot == 0 || wanted >= slot || coming);
    // While more words come the conversation does not get lower.
    assert!(!coming || still || next.max(bubbles) == slot.max(bubbles));
    assert!(slot > bubbles || next == 0);
}

/// Nobody is told that an answer is over while words of it still come on the screen, and one that is over is not written for
/// ever. The end of a line is let go before that, or it would never be shown.
#[kani::proof]
fn writing_ends() {
    let (open, silent, uncovered): (bool, u32, bool) = kani::any();
    assert!(uncovered || is_written(open, silent, uncovered));
    assert!(!is_written(false, silent, true));
    assert!(silent < FALLS_SILENT || !is_written(open, silent, true));
    assert!(!holds_back(false, silent) && LETS_GO < FALLS_SILENT);
    assert!(!holds_back(open, silent) || is_written(open, silent, uncovered));
}

/// What is shown of the words is a beginning that ends with a word, and more words never take any of it away. Six letters and
/// two more: a word counts as long from four on here, and each more repeats the step.
#[kani::proof]
#[kani::unwind(10)]
fn words_come_whole() {
    let words: [u8; 8] = kani::any();
    let (many, more): (usize, usize) = kani::any();
    kani::assume(many <= more && more <= 8);
    let (shown, later) = (whole_words(&words[..many]), whole_words(&words[..more]));
    assert!(shown <= many);
    assert!(shown == 0 || shown == many || matches!(words[shown - 1], b' ' | b'\n' | b'\t'));
    // A table that begins after what is shown hides nothing of it.
    assert!(shown <= later || words[..more].contains(&b'|'));
}

/// What opens with a conversation and what comes above it do not come in one by one.
#[kani::proof]
fn only_what_is_new_comes_in() {
    let (new, above): (bool, bool) = kani::any();
    assert!(comes_in(new, above) == (new && above));
}
