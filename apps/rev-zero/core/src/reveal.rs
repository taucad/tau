//! An answer as it comes on the screen: its lines as they were laid out, and for every picture how large each bubble is and
//! how far its words are uncovered. `protocol/pour.rs` has the rules and `proofs/src/pour.rs` what holds of them. This keeps
//! the lines in order and asks for each bubble. Nothing here decides: every pace, size and limit is asked of those rules.

use crate::protocol::pour::{
    Line, Pour, Room, SECOND, UNIT, line_length, looks_ahead, may_go, opens, pour_step, rises, room_step, slot_step, whole_words,
};
use crate::protocol::{BUBBLE_SIDE, BUBBLE_TOP, WITHIN};
use std::sync::{Mutex, MutexGuard, PoisonError};

/// Something in a bubble, in points from the bubble's own corner. They come in the order in which they are read.
#[derive(uniffi::Record, Clone, Copy, Debug)]
pub struct RevealSpan {
    pub bubble: u32,
    /// What lies behind words, such as the ground of code. It is there with the first of its lines, as wide as it is.
    pub is_ground: bool,
    pub left: f64,
    pub right: f64,
    pub top: f64,
    pub bottom: f64,
}

/// How large a bubble is.
#[derive(uniffi::Record, Clone, Copy, Debug, Default, PartialEq)]
pub struct RevealSize {
    pub width: f64,
    pub height: f64,
}

/// A line in which words fade in: whole up to `full`, and nothing from `front` on. Both may lie beside the line.
#[derive(uniffi::Record, Clone, Copy, Debug, PartialEq)]
pub struct RevealEdge {
    pub top: f64,
    pub bottom: f64,
    pub full: f64,
    pub front: f64,
}

#[derive(uniffi::Record, Clone, Debug, Default, PartialEq)]
pub struct RevealedBubble {
    pub size: RevealSize,
    /// The room between it and the one before.
    pub gap: f64,
    /// Everything down to here is there in full.
    pub whole: f64,
    pub edges: Vec<RevealEdge>,
}

#[derive(uniffi::Record, Clone, Debug, Default, PartialEq)]
pub struct RevealPicture {
    pub bubbles: Vec<RevealedBubble>,
    /// The height that the answer keeps at least.
    pub slot: f64,
    /// Everything that came can be seen.
    pub is_uncovered: bool,
    /// The next picture would be the same.
    pub is_resting: bool,
}

struct Placed {
    line: Line,
    bubble: usize,
    left: u32,
    /// The strip of the bubble that belongs to it. All strips together are the bubble.
    top: u32,
    bottom: u32,
}

#[derive(Default)]
struct State {
    lines: Vec<Placed>,
    /// Each bubble as it is once all of it is there.
    wholes: Vec<Room>,
    rooms: Vec<Room>,
    pour: Pour,
    slot: u32,
    /// The next layout is shown as it is.
    is_joining: bool,
}

#[derive(uniffi::Object, Default)]
pub struct Reveal {
    state: Mutex<State>,
}

#[uniffi::export]
impl Reveal {
    /// `slot` is the height of what stood where the answer comes. `is_joining`: some of it was there before anybody looked.
    #[uniffi::constructor]
    pub fn new(slot: f64, is_joining: bool) -> Self {
        Self { state: Mutex::new(State { slot: units(slot), is_joining, ..Default::default() }) }
    }

    /// Another answer takes the place of this one.
    pub fn renew(&self) {
        let mut state = self.lock();
        state.slot = state.slot.max(state.height());
        (state.lines, state.wholes, state.rooms, state.pour) = Default::default();
    }

    /// What stood under it has gone, and `height` with it.
    pub fn take_room(&self, height: f64) {
        let mut state = self.lock();
        state.slot = state.slot.max(state.height()).saturating_add(units(height));
    }

    /// The height that the answer keeps at least.
    pub fn slot(&self) -> f64 {
        points(self.lock().slot)
    }

    /// Nobody saw it for a while, so there is nothing left to come in.
    pub fn join(&self) {
        self.lock().is_joining = true;
    }

    /// It was laid out, with what has come since.
    pub fn lay(&self, spans: Vec<RevealSpan>, wholes: Vec<RevealSize>) {
        let mut state = self.lock();
        state.lines = lines(&spans, &wholes);
        state.wholes = wholes.iter().map(|size| Room { wide: units(size.width), high: units(size.height) }).collect();
        // Bubbles of one answer are equally wide from the start.
        let known = state.rooms.len();
        let more: Vec<Room> = state.wholes.iter().enumerate().skip(known).map(|(at, whole)| Room { wide: if at == 0 { 0 } else { whole.wide }, high: 0 }).collect();
        state.rooms.extend(more);
        let many = state.wholes.len();
        state.rooms.truncate(many);
        let end = state.end();
        state.pour.front = state.pour.front.min(end);
        state.pour.full = state.pour.full.min(state.pour.front);
    }

    /// The next picture, `time` seconds after the last. `is_coming` while more words are on their way.
    pub fn step(&self, time: f64, is_held: bool, is_coming: bool, is_still: bool) -> RevealPicture {
        self.lock().step((time * f64::from(1 << SECOND)).clamp(1.0, 65_536.0) as u32, is_held, is_coming, is_still)
    }
}

impl Reveal {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl State {
    fn end(&self) -> u32 {
        self.lines.last().map_or(0, |last| last.line.end())
    }

    /// It opens with the bubble below it, and slower than that, so that both together are no jump.
    fn gap(room: Room) -> u32 {
        (room.high / 4).min(WITHIN * UNIT)
    }

    fn height(&self) -> u32 {
        Self::sum(&self.rooms)
    }

    fn sum(rooms: &[Room]) -> u32 {
        rooms.iter().enumerate().map(|(at, room)| room.high + if at == 0 { 0 } else { Self::gap(*room) }).sum()
    }

    /// What each bubble needs so that all before `place` can be seen.
    fn held(&self, bubble: usize, place: u32) -> Room {
        // The line that holds the last thing that is seen.
        let seen = self.lines.iter().rposition(|placed| placed.line.start < place);
        let Some(seen) = seen else { return Room::default() };
        match self.lines[..=seen].iter().rfind(|placed| placed.bubble == bubble) {
            Some(placed) => placed.line.holds(place),
            None => Room::default(),
        }
    }

    /// The size each bubble is on its way to, when all is there up to `full` and the front will soon be at `place`.
    fn wanted(&self, bubble: usize, full: u32, place: u32) -> Room {
        let whole = self.wholes[bubble];
        let start = self.lines.iter().find(|placed| placed.bubble == bubble).map_or(0, |first| first.line.start);
        let room = self.wanted_open(bubble, whole, place);
        Room { high: opens(room.high, start, full), ..room }
    }

    fn wanted_open(&self, bubble: usize, whole: Room, place: u32) -> Room {
        let Some(at) = self.lines.iter().rposition(|placed| placed.line.start <= place).filter(|_| place < self.end()) else { return whole };
        let (here, next) = (&self.lines[at], self.lines.get(at + 1));
        let is_one = self.wholes.len() == 1;
        if bubble < here.bubble {
            whole
        } else {
            let next = next.filter(|next| next.bubble == bubble).map(|next| next.line.high);
            let wide = if is_one { here.line.holds(place).wide.min(whole.wide) } else { whole.wide };
            Room { wide, high: rises(here.line, next, place).min(whole.high) }
        }
    }

    fn step(&mut self, time: u32, is_held: bool, is_coming: bool, is_still: bool) -> RevealPicture {
        let before = (self.pour, self.rooms.clone(), self.slot);
        let end = self.end();
        if let Some(last) = self.lines.last() {
            let seen = last.line.start + last.line.trail.saturating_sub(last.line.lead);
            let limit = may_go(self.pour.front, seen, end, is_held);
            if std::mem::take(&mut self.is_joining) {
                self.pour = Pour { front: limit, full: limit, speed: 0 };
                self.rooms = (0..self.wholes.len()).map(|bubble| self.wanted(bubble, limit, limit)).collect();
                self.slot = 0;
            }
            let ahead = if is_still { limit } else { looks_ahead(self.pour, end) };
            let full = if is_still { limit } else { self.pour.full };
            let wanted: Vec<Room> = (0..self.rooms.len()).map(|bubble| self.wanted(bubble, full, ahead)).collect();
            let rooms = self.rooms.iter().zip(&wanted).enumerate();
            self.rooms = rooms.map(|(bubble, (room, wanted))| room_step(*room, *wanted, self.held(bubble, self.pour.front), time, is_still)).collect();
            // The front goes through one line at a time, unless nothing moves. Then all there is room for comes at once.
            loop {
                let front = self.pour.front;
                let Some(here) = self.lines.iter().rfind(|placed| placed.line.start <= front) else { break };
                let gate = here.line.gate(self.rooms[here.bubble]);
                self.pour = pour_step(self.pour, gate, limit, time, is_still);
                if !is_still || self.pour.front == front {
                    break;
                }
            }
            self.slot = slot_step(self.slot, self.height(), Self::sum(&self.wholes), time, is_coming, is_still);
        }
        let is_uncovered = self.pour.front >= end && self.pour.full >= end && !self.lines.is_empty();
        let is_resting = !is_held && !is_coming && is_uncovered && before == (self.pour, self.rooms.clone(), self.slot);
        RevealPicture { bubbles: (0..self.rooms.len()).map(|bubble| self.picture(bubble)).collect(), slot: points(self.slot), is_uncovered, is_resting }
    }

    fn picture(&self, bubble: usize) -> RevealedBubble {
        let (room, Pour { front, full, .. }) = (self.rooms[bubble], self.pour);
        let mut whole = 0.0;
        let mut edges = vec![];
        for Placed { line, left, top, bottom, .. } in self.lines.iter().filter(|placed| placed.bubble == bubble) {
            if line.end() <= full {
                whole = points(*bottom);
            } else if line.start < front {
                let x = |place: u32| points(*left) + points(place) - points(line.start);
                edges.push(RevealEdge { top: points(*top), bottom: points(*bottom), full: x(full), front: x(front) });
            }
        }
        RevealedBubble {
            size: RevealSize { width: points(room.wide), height: points(room.high) },
            gap: if bubble == 0 { 0.0 } else { points(Self::gap(room)) },
            whole,
            edges,
        }
    }
}

impl Default for Pour {
    fn default() -> Self {
        Self { front: 0, full: 0, speed: 0 }
    }
}

impl Default for Room {
    fn default() -> Self {
        Self { wide: 0, high: 0 }
    }
}

fn units(points: f64) -> u32 {
    (points * f64::from(UNIT)).ceil().clamp(0.0, 1e9) as u32
}

fn points(units: u32) -> f64 {
    f64::from(units) / f64::from(UNIT)
}

/// The lines of all bubbles, one behind the other. What stands beside a line, such as the mark of a list or another cell of a
/// table, belongs to it.
fn lines(spans: &[RevealSpan], wholes: &[RevealSize]) -> Vec<Placed> {
    let mut placed: Vec<Placed> = vec![];
    let mut start = 0;
    for (bubble, whole) in wholes.iter().enumerate() {
        let its = |is_ground: bool| spans.iter().filter(move |span| span.bubble as usize == bubble && span.is_ground == is_ground && span.bottom > span.top);
        let mut words: Vec<RevealSpan> = its(false).copied().collect();
        words.sort_by(|one, other| one.top.total_cmp(&other.top));
        let mut rows: Vec<RevealSpan> = vec![];
        for span in words {
            match rows.last_mut() {
                // More than half of the lower one lies beside it.
                Some(row) if row.bottom - span.top > (row.bottom - row.top).min(span.bottom - span.top) / 2.0 => {
                    (row.left, row.right, row.bottom) = (row.left.min(span.left), row.right.max(span.right), row.bottom.max(span.bottom));
                }
                _ => rows.push(span),
            }
        }
        if rows.is_empty() {
            rows.push(RevealSpan { bubble: bubble as u32, is_ground: false, left: 0.0, right: whole.width, top: 0.0, bottom: whole.height });
        }
        for ground in its(true) {
            let beside: Vec<usize> = (0..rows.len()).filter(|at| rows[*at].bottom > ground.top && rows[*at].top < ground.bottom).collect();
            for at in &beside {
                rows[*at].right = rows[*at].right.max(ground.right);
            }
            if let Some(last) = beside.last() {
                rows[*last].bottom = rows[*last].bottom.max(ground.bottom);
            }
        }
        let (mut high, mut top) = (0, 0);
        for (at, row) in rows.iter().enumerate() {
            let is_last = at + 1 == rows.len();
            let limit = |edge: f64| edge.min(whole.width);
            let need = |right: f64| units(limit(right + f64::from(BUBBLE_SIDE)));
            let (lead, trail) = (need(row.left), need(row.right).max(need(row.left)));
            let next = if is_last { units(whole.height) } else { units((row.bottom + f64::from(BUBBLE_TOP)).min(whole.height)).max(high) };
            let bottom = if is_last { units(whole.height) } else { units((row.bottom + rows[at + 1].top) / 2.0).min(next).max(top) };
            let length = line_length(trail - lead, next - high.min(next));
            placed.push(Placed { line: Line { start, length, lead, trail, high: next, before: 0 }, bubble, left: units(row.left), top, bottom });
            start += length;
            (high, top) = (next, bottom);
        }
        // Each needs what the ones before it do.
        let mut widest = 0;
        for one in placed.iter_mut().filter(|one| one.bubble == bubble) {
            one.line.before = widest;
            widest = widest.max(one.line.trail);
        }
    }
    placed
}

/// The part of an answer that can be laid out while more of it comes. `is_held`: its last word may not be over.
#[uniffi::export]
pub fn said_whole_words(words: String, is_held: bool) -> String {
    if !is_held {
        return words;
    }
    let end = whole_words(words.as_bytes());
    words.get(..end).map_or_else(|| words.clone(), str::to_string)
}
