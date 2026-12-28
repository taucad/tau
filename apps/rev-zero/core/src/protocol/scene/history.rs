//! What a line of events says, and the events that Undo, Redo and going back add to it.

use super::list::List;
use super::types::*;

/// What every event has.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Head {
    /// The newest event its author had on screen.
    pub follows: Version,
    /// Its place in the line: 1 for the first event.
    pub depth: u64,
    /// The view it landed in.
    pub view: View,
    pub origin: Origin,
    /// A change, or a mark.
    pub change: bool,
}

/// The events a device holds, asked one small question at a time, always about an event it does hold.
///
/// `writer` and `undone` have to answer what [`find_writer`] and [`count_undone`] answer, which read the line event by
/// event. They are asked for apart because an index answers them at once.
pub trait Past<K, V> {
    fn head(&self, event: Address) -> Head;
    /// The registers a change writes, by place. `None` past the last one, and for a mark.
    fn written(&self, event: Address, place: usize) -> Option<K>;
    /// What a change gives a register it writes. `None` is unset.
    fn given(&self, event: Address, register: &K) -> Option<V>;
    /// The registers a change was worked out from, by place.
    fn behind(&self, event: Address, place: usize) -> Option<K>;
    /// The changes a mark names, by place, each with how often it has now been undone or redone.
    fn marked(&self, event: Address, place: usize) -> Option<(Address, u32)>;
    /// The newest change in version `at` that writes the register, whether it counts or not.
    fn writer(&self, at: Version, register: &K) -> Version;
    /// How often a change was undone and redone, as version `at` has it.
    fn undone(&self, at: Version, change: Address) -> u32;
}

pub fn find_writer<K: PartialEq, V>(past: &impl Past<K, V>, at: Version, register: &K) -> Version {
    let mut here = at;
    while let Some(event) = here {
        let mut place = 0;
        while let Some(written) = past.written(event, place) {
            if written == *register {
                return here;
            }
            place += 1;
        }
        here = past.head(event).follows;
    }
    None
}

/// Each mark says a greater number than the one before it, so the newest mark that names the change has the answer.
pub fn count_undone<K, V>(past: &impl Past<K, V>, at: Version, change: Address) -> u32 {
    let mut here = at;
    while let Some(event) = here {
        // No mark is older than the change it names.
        if event == change {
            break;
        }
        let mut place = 0;
        while let Some((marked, times)) = past.marked(event, place) {
            if marked == change {
                return times;
            }
            place += 1;
        }
        here = past.head(event).follows;
    }
    0
}

fn counts(times: u32) -> bool {
    times % 2 == 0
}

/// The change that gives a register its value in version `at`: the newest one that writes it and counts.
pub fn winner<K, V>(past: &impl Past<K, V>, at: Version, register: &K) -> Version {
    let mut here = past.writer(at, register);
    while let Some(change) = here {
        if counts(past.undone(at, change)) {
            break;
        }
        here = past.writer(past.head(change).follows, register);
    }
    here
}

/// What a register reads as when `winner` gives it its value. `None` is unset.
pub fn value_of<K, V>(past: &impl Past<K, V>, winner: Version, register: &K) -> Option<V> {
    winner.and_then(|change| past.given(change, register))
}

/// What a register reads as in version `at`.
pub fn read<K, V>(past: &impl Past<K, V>, at: Version, register: &K) -> Option<V> {
    value_of(past, winner(past, at, register), register)
}

/// Adds what is not in the list yet.
pub(super) fn include<T: PartialEq>(list: &mut List<T>, item: T) {
    if !list.iter().any(|there| *there == item) {
        list.push(item);
    }
}

/// Adds the changes an event is about: itself, or the ones it marks.
fn include_changes<K, V>(past: &impl Past<K, V>, event: Address, head: Head, changes: &mut List<Address>) {
    if head.change {
        include(changes, event);
    }
    let mut place = 0;
    while let Some((change, _)) = past.marked(event, place) {
        include(changes, change);
        place += 1;
    }
}

/// The registers that any of these changes writes.
pub fn written_by<K: PartialEq, V>(past: &impl Past<K, V>, changes: &List<Address>) -> List<K> {
    let mut registers = List::new();
    for change in changes.iter() {
        let mut place = 0;
        while let Some(register) = past.written(*change, place) {
            include(&mut registers, register);
            place += 1;
        }
    }
    registers
}

/// The registers touched in version `at` since `base`: those that an event after it writes, and those that a change
/// marked after it writes. `None` when `base` is no version `at` has passed through.
pub fn touched_since<K: PartialEq, V>(past: &impl Past<K, V>, at: Version, base: Version) -> Option<List<K>> {
    let mut changes = List::new();
    let mut here = at;
    while here != base {
        let event = here?;
        let head = past.head(event);
        include_changes(past, event, head, &mut changes);
        here = head.follows;
    }
    Some(written_by(past, &changes))
}

/// For each register that was ever written, the change that gives it its value, if one still does.
///
/// This is the saved scene: always what [`winner`] says of the view's version, kept so that reading a value needs no search.
pub type Winners<K> = List<(K, Version)>;

pub fn winning<K: PartialEq>(winners: &Winners<K>, register: &K) -> Version {
    winners.iter().find(|(written, _)| written == register).and_then(|(_, change)| *change)
}

fn settle<K: Clone + PartialEq>(winners: &mut Winners<K>, register: &K, winner: Version) {
    match winners.iter_mut().find(|(written, _)| written == register) {
        Some(entry) => entry.1 = winner,
        None => winners.push((register.clone(), winner)),
    }
}

/// Works an event into the winners of the version it follows. `past` holds the event already. A change is read alone.
/// For a mark, only the registers of the changes it names are looked up again.
pub fn apply<K: Clone + PartialEq, V>(past: &impl Past<K, V>, winners: &mut Winners<K>, event: Address) {
    let head = past.head(event);
    let mut changes = List::new();
    include_changes(past, event, head, &mut changes);
    for register in written_by(past, &changes).iter() {
        let now = if head.change { Some(event) } else { winner(past, Some(event), register) };
        settle(winners, register, now);
    }
}

/// The step of a change that lands on top of `newest`: the step of that event when it is a change of the same request,
/// and the fresh name otherwise. So a step is an unbroken run, and nothing has to be remembered between two changes.
pub fn step_for(newest: Option<Head>, request: Request, fresh: Step) -> Step {
    match newest {
        Some(head) if head.change && head.origin.request == request => head.origin.step,
        _ => fresh,
    }
}

/// What one press of Undo or Redo marks. Empty when there is nothing to take back or to bring back.
pub type Marks = List<(Address, u32)>;

/// Undo takes back the changes that count of the newest step that has one. The change that opened the project, the only
/// one that follows nothing, is out of its reach.
pub fn undo_plan<K, V>(past: &impl Past<K, V>, at: Version) -> Marks {
    let mut marks = Marks::new();
    let mut step = None;
    let mut here = at;
    while let Some(event) = here {
        let head = past.head(event);
        // A step is an unbroken run, so nothing older belongs to it.
        if head.follows.is_none() || step.is_some_and(|step| step != head.origin.step) {
            break;
        }
        if head.change {
            let times = past.undone(at, event);
            if counts(times) {
                step = Some(head.origin.step);
                marks.push((event, times + 1));
            }
        }
        here = head.follows;
    }
    marks
}

/// Redo brings back what the newest press still hides, unless a change that counts was made since that press.
pub fn redo_plan<K, V>(past: &impl Past<K, V>, at: Version) -> Marks {
    let mut here = at;
    while let Some(event) = here {
        let head = past.head(event);
        if head.change && head.follows.is_some() && counts(past.undone(at, event)) {
            break;
        }
        let mut hidden = Marks::new();
        let mut place = 0;
        while let Some((change, times)) = past.marked(event, place) {
            if !counts(times) && past.undone(at, change) == times {
                hidden.push((change, times + 1));
            }
            place += 1;
        }
        if !hidden.is_empty() {
            return hidden;
        }
        here = head.follows;
    }
    Marks::new()
}

/// What a change is to write, and the registers it was worked out from.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Plan<K, V> {
    pub writes: List<Entry<K, V>>,
    pub reads: List<K>,
}

/// Adds what the change that gave a register its value was worked out from.
pub(super) fn include_behind<K: PartialEq, V>(past: &impl Past<K, V>, winner: Version, reads: &mut List<K>) {
    let Some(change) = winner else { return };
    let mut place = 0;
    while let Some(register) = past.behind(change, place) {
        include(reads, register);
        place += 1;
    }
}

/// Going back to version `to`: of the registers touched since then, those that read differently now get what they read as
/// then, and the change keeps what those values were worked out from.
pub fn restore_plan<K: Clone + PartialEq, V: PartialEq>(
    past: &impl Past<K, V>,
    winners: &Winners<K>,
    touched: &List<K>,
    to: Version,
) -> Plan<K, V> {
    let mut plan = Plan { writes: List::new(), reads: List::new() };
    for register in touched.iter() {
        let then = winner(past, to, register);
        let value = value_of(past, then, register);
        if value != value_of(past, winning(winners, register), register) {
            include_behind(past, then, &mut plan.reads);
            plan.writes.push((register.clone(), value));
        }
    }
    plan
}

/// One row of a view's history: the changes of a step, or the change that opened the project.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Run {
    /// Its changes, the newest one first. The view had it whole at the version that the first of these names.
    pub changes: List<Address>,
    /// Whether it counts in the version that was asked about. Undo takes a step back whole, so all of it does or none.
    pub counts: bool,
    /// Where the next row is looked for.
    pub before: Version,
}

/// The newest row at or below `here`, for the history of version `at`. Undo and Redo are no rows: they change whether a
/// row counts. The change that opened the project stands alone, because Undo does not reach it.
pub fn run_below<K, V>(past: &impl Past<K, V>, at: Version, here: Version) -> Option<Run> {
    let mut newest = here?;
    while !past.head(newest).change {
        newest = past.head(newest).follows?;
    }
    let Head { follows, origin, .. } = past.head(newest);
    let mut run = Run { changes: List::new(), counts: counts(past.undone(at, newest)), before: follows };
    run.changes.push(newest);
    if follows.is_none() {
        return Some(run);
    }
    while let Some(event) = run.before {
        let head = past.head(event);
        // A press has a step of its own, so the changes of a step have nothing between them.
        if head.follows.is_none() || head.origin.step != origin.step {
            break;
        }
        run.changes.push(event);
        run.before = head.follows;
    }
    Some(run)
}
