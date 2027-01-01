//! How the words of an answer come on the screen while it is given: how fast, how each of them fades in, and how the bubble
//! grows with them.
//!
//! What has arrived is laid out at once, and only uncovered little by little. So nothing that is seen is ever laid out again
//! for a word that follows, and one picture costs no more than moving an edge. The lines stand one behind the other on a way
//! that the `front` goes along. Before it nothing is seen, `full` follows it, and between the two the words fade in.
//!
//! All lengths are in units, 64 to a point, and times in ticks, 65,536 to a second. Both are powers of two, and so is every
//! rate, because the prover follows a shift and not a division. A `Room` is that of a whole bubble, with the air at its edges.

/// A second is two to the power of this in ticks.
pub const SECOND: u32 = 16;
/// So many units are a point.
pub const UNIT: u32 = 64;
/// The front never goes faster than this in a second, however much has arrived at once.
pub const FASTEST: u32 = 6_000 * UNIT;
/// While there is something to show it goes at least this fast.
pub const SLOWEST: u32 = 160 * UNIT;
/// It gets faster by no more than this in a second.
pub const QUICKENS: u32 = 4_000 * UNIT;
/// In a second so many times what waits comes on the screen. That evens out the lumps in which the network brings words.
pub const EVENS: u32 = 2;
/// A word takes one part in so many of a second to fade in.
pub const FADES: u32 = 3;
/// The room is this part of a second ahead of the front.
pub const AHEAD: u32 = 4;
/// A room takes the size that it wants in about this part of a second.
pub const SETTLES: u32 = 8;
/// It gets there at last, with this speed at least.
pub const ARRIVES: u32 = 60 * UNIT;
/// No picture stands for more time than this, so that a busy moment makes no jump.
pub const LONGEST: u32 = 2_200;
/// The end of a line that may still be broken elsewhere when more words come: the system leaves no word alone in the last one.
pub const HELD: u32 = 110 * UNIT;
/// A line counts as at least this long, and as this many times what it adds to the height.
pub const LEAST_LINE: u32 = 60 * UNIT;
pub const STEEPEST: u32 = 4;
/// Without a new word for so long, what is held is let go.
pub const LETS_GO: u32 = 300;
/// Without one for so long, in thousandths of a second, nobody writes any more, and what goes on may be said again.
pub const FALLS_SILENT: u32 = 700;

/// How far an answer is uncovered.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Pour {
    pub front: u32,
    /// Everything before this is there in full.
    pub full: u32,
    /// In units a second.
    pub speed: u32,
}

/// How large a bubble is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Room {
    pub wide: u32,
    pub high: u32,
}

/// One line of a bubble, on the way of the front. Sizes are what the bubble needs to hold it, with the air at its edges.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Line {
    pub start: u32,
    pub length: u32,
    /// How wide the bubble has to be where the line begins, and where it ends.
    pub lead: u32,
    pub trail: u32,
    pub high: u32,
    /// What the lines before it in the same bubble need, and it at least.
    pub before: u32,
}

impl Line {
    pub fn end(&self) -> u32 {
        self.start.saturating_add(self.length)
    }

    /// What the bubble needs so that all before `place` can be seen in it.
    pub fn holds(&self, place: u32) -> Room {
        let into = place.saturating_sub(self.start);
        let wide = self.lead.saturating_add(into).min(self.trail);
        Room { wide: wide.max(self.before), high: self.high }
    }

    /// How far the front may go in this line while the bubble has this room.
    pub fn gate(&self, room: Room) -> u32 {
        if room.high < self.high || room.wide < self.before || room.wide < self.lead.min(self.trail) {
            self.start
        } else if room.wide >= self.trail {
            self.end()
        } else {
            self.start.saturating_add(room.wide - self.lead).min(self.end())
        }
    }
}

/// How long a line is on the way. A high one takes its time, so that the bubble never grows faster than the eye can follow.
pub fn line_length(width: u32, rise: u32) -> u32 {
    width.max(rise.saturating_mul(STEEPEST)).max(LEAST_LINE)
}

/// Part of `length`, as `place` is of `whole`.
fn part(length: u32, place: u32, whole: u32) -> u32 {
    if place >= whole { length } else { ((u64::from(length) * u64::from(place) / u64::from(whole)) as u32).min(length) }
}

/// The height wanted while the front is at `place` in a line: it grows evenly from this line's to the next one's, and is there
/// when the front is. `next` is that of the next line in the same bubble.
pub fn rises(line: Line, next: Option<u32>, place: u32) -> u32 {
    let more = next.unwrap_or(line.high).saturating_sub(line.high);
    line.high.saturating_add(part(more, place.saturating_sub(line.start), line.length))
}

/// The height wanted of a bubble whose words begin at `start`. Until everything before it is there in `full` there is none of
/// it: nothing stands under the bubble that is being written, not even an empty one.
pub fn opens(high: u32, start: u32, full: u32) -> u32 {
    if full < start { 0 } else { high }
}

/// How far something goes in `time` at `speed`, and at least a unit.
fn goes(speed: u32, time: u32) -> u32 {
    ((u64::from(speed) * u64::from(time)) >> SECOND).clamp(1, u64::from(u32::MAX)) as u32
}

/// What goes of `far` in `time`, when `rate` times all of it would go in a second. Never more than there is.
fn eases(far: u32, rate: u32, time: u32) -> u32 {
    ((u64::from(far) * u64::from(rate * time)) >> SECOND).min(u64::from(far)) as u32
}

/// The place that is looked at to see how much room will be needed.
pub fn looks_ahead(pour: Pour, end: u32) -> u32 {
    pour.front.saturating_add(pour.speed.max(SLOWEST) / AHEAD).min(end)
}

/// The next speed. It grows little by little, and falls only as less is waiting.
pub fn next_speed(speed: u32, waiting: u32, time: u32) -> u32 {
    let wanted = waiting.saturating_mul(EVENS).clamp(SLOWEST, FASTEST);
    wanted.min(speed.saturating_add(goes(QUICKENS, time)))
}

/// One side of a room on its way to the size that is `wanted`.
pub fn settles(size: u32, wanted: u32, time: u32) -> u32 {
    let far = size.abs_diff(wanted);
    let step = eases(far, SETTLES, time).max(goes(ARRIVES, time)).min(far);
    if wanted > size { size + step } else { size - step }
}

/// How far the front may go of what has arrived. `seen` is where the words of the last line end, and `end` the way of it.
pub fn may_go(front: u32, seen: u32, end: u32, is_held: bool) -> u32 {
    if is_held { seen.min(end).saturating_sub(HELD).max(front.min(end)) } else { end }
}

/// The next picture of the room of the bubble that the front is in. It never leaves out what is seen already.
pub fn room_step(room: Room, wanted: Room, held: Room, time: u32, is_still: bool) -> Room {
    let time = time.min(LONGEST);
    let next = if is_still { wanted } else { Room { wide: settles(room.wide, wanted.wide, time), high: settles(room.high, wanted.high, time) } };
    Room { wide: next.wide.max(held.wide), high: next.high.max(held.high) }
}

/// The next picture of the words. `gate` is as far as the bubble has room, `limit` as far as they may be shown. With Reduce
/// Motion no edge runs along the lines: what has arrived fades in where it stands.
pub fn pour_step(pour: Pour, gate: u32, limit: u32, time: u32, is_still: bool) -> Pour {
    let time = time.min(LONGEST);
    let end = gate.min(limit).max(pour.front);
    let speed = next_speed(pour.speed, limit.saturating_sub(pour.front), time);
    let front = if is_still { end } else { pour.front.saturating_add(goes(speed, time)).min(end) };
    let left = front.saturating_sub(pour.full);
    let mut step = eases(left, FADES, time);
    // Where the front rests the last words become whole soon.
    if front == pour.front || is_still {
        step = step.max(goes(SLOWEST * 4, time));
    }
    let is_resting = limit <= front;
    Pour { front, full: pour.full.saturating_add(step.max(1)).min(front), speed: if is_resting { 0 } else { speed } }
}

/// How strong what stands at `place` is drawn, in thousandths.
pub fn strength(pour: Pour, place: u32) -> u32 {
    if place < pour.full {
        1_000
    } else if place >= pour.front {
        0
    } else {
        part(1_000, pour.front - place, pour.front - pour.full)
    }
}

/// The place where the line stood that says what goes on, or an answer before this one. The bubbles come into it. It stays
/// while more words come (`is_coming`) and then closes on the height of all of them (`wanted`), so it does not get lower only to
/// grow again. Nothing once it is no higher than they are.
pub fn slot_step(slot: u32, bubbles: u32, wanted: u32, time: u32, is_coming: bool, is_still: bool) -> u32 {
    if slot <= bubbles || is_still {
        return 0;
    }
    if is_coming {
        return slot;
    }
    let next = settles(slot, wanted.max(bubbles).min(slot), time.min(LONGEST));
    if next <= bubbles { 0 } else { next }
}

/// Whether the bubble is still being written, so that nothing of the app's own may stand under it. `silent` is how many
/// thousandths of a second no word has come. `is_uncovered`: everything that came can be seen.
#[cfg_attr(not(kani), uniffi::export)]
pub fn is_written(is_open: bool, silent: u32, is_uncovered: bool) -> bool {
    !is_uncovered || (is_open && silent < FALLS_SILENT)
}

/// Whether the end of the last line is held back, because it may still be broken elsewhere.
#[cfg_attr(not(kani), uniffi::export)]
pub fn holds_back(is_open: bool, silent: u32) -> bool {
    is_open && silent < LETS_GO
}

/// How many bytes of an answer that is still being given are shown: up to the last whole word, because the rest of a word
/// may move it to the next line, and without the last row of a table, whose cells still come. Letters that stand in no words
/// for so long, as in some languages, are shown as they come.
pub fn whole_words(words: &[u8]) -> usize {
    let is_space = |byte: u8| matches!(byte, b' ' | b'\n' | b'\t');
    let line = words.iter().rposition(|byte| *byte == b'\n').map_or(0, |place| place + 1);
    if words[line..].iter().find(|byte| **byte != b' ') == Some(&b'|') {
        return line;
    }
    let word = words.iter().rposition(|byte| is_space(*byte)).map_or(0, |place| place + 1);
    if words.len() - word > LONGEST_WORD { words.len() } else { word }
}

/// In bytes. A longer one is an address, or words without spaces.
pub const LONGEST_WORD: usize = if cfg!(kani) { 3 } else { 48 };

/// Whether a part of a conversation that was not there before comes in little by little. Not in one that opens, where all is
/// new, and not what comes above the first that was there: those are earlier messages, on the way up.
#[cfg_attr(not(kani), uniffi::export)]
pub fn comes_in(is_new: bool, has_known_above: bool) -> bool {
    is_new && has_known_above
}
