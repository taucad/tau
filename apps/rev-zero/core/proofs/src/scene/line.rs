//! Any line of up to [`N`] events over two registers, as the owner can have made it, and what the definitions say of it.

use crate::protocol::scene::*;

/// Events in a line. Undo, Redo, Undo again of a change that sits on another one needs five.
pub const N: usize = 4;
pub const REGISTERS: usize = 2;

pub type K = u8;
pub type V = u8;

/// The list of the items, beside the registers.
pub const LIST: K = 9;

/// An item is there while the second register is set.
impl Thing for K {
    fn list() -> K {
        LIST
    }

    fn lists(&self) -> bool {
        *self == 1
    }
}

/// The events in a form that a definition can be written over, a list for each thing an event has. (A list of records
/// is what one would write, but Kani 0.69 reads two different values from one place of it. `a_place_holds_one_thing`
/// is there to notice should that ever happen here.)
pub struct Line {
    pub count: usize,
    /// A change, or a mark.
    pub change: [bool; N],
    /// What an event gives each register, if anything.
    pub writes: [[Option<Option<V>>; REGISTERS]; N],
    pub reads: [[bool; REGISTERS]; N],
    /// The number an event gives each change before it, or 0.
    pub marks: [[u32; N]; N],
    pub request: [u8; N],
    pub step: [u8; N],
    /// For each number of events, how often each change was undone or redone (`undoLen`), and which event wrote each
    /// register last.
    undone: [[u32; N]; N + 1],
    written: [[Version; REGISTERS]; N + 1],
}

pub fn name(place: usize) -> Address {
    Address(7, place as Word)
}

pub fn place(address: Address) -> usize {
    address.1 as usize
}

/// The version that has the first `count` events.
pub fn version(count: usize) -> Version {
    if count == 0 { None } else { Some(name(count - 1)) }
}

/// How many events a version has.
pub fn length(version: Version) -> usize {
    version.map_or(0, |newest| place(newest) + 1)
}

fn any_value() -> Option<V> {
    if kani::any() { Some(kani::any()) } else { None }
}

fn any_writes() -> [Option<Option<V>>; REGISTERS] {
    [if kani::any() { Some(any_value()) } else { None }, if kani::any() { Some(any_value()) } else { None }]
}

impl Line {
    /// Every line of at most `most` events that the owner can have made: each change writes something, the device names the
    /// steps, and each mark names changes before it with the next number.
    pub fn any(most: usize) -> Line {
        let count: usize = kani::any();
        kani::assume(count <= most && most <= N);
        let mut line = Line {
            count,
            change: [true; N],
            writes: [[None; REGISTERS]; N],
            reads: [[false; REGISTERS]; N],
            marks: [[0; N]; N],
            request: kani::any(),
            step: [0; N],
            undone: [[0; N]; N + 1],
            written: [[None; REGISTERS]; N + 1],
        };
        for index in 0..most {
            line.change[index] = kani::any();
            line.step[index] = index as u8;
            if line.change[index] {
                line.writes[index] = any_writes();
                line.reads[index] = [kani::any(), kani::any()];
                kani::assume(line.writes[index][0].is_some() || line.writes[index][1].is_some());
                if index > 0 && line.change[index - 1] && line.request[index - 1] == line.request[index] {
                    line.step[index] = line.step[index - 1];
                }
            } else {
                let mut some = false;
                for change in 0..index {
                    if line.change[change] && kani::any() {
                        line.marks[index][change] = line.undone[index][change] + 1;
                        some = true;
                    }
                }
                kani::assume(some);
            }
            for change in 0..N {
                line.undone[index + 1][change] = line.undone[index][change].max(line.marks[index][change]);
            }
            for register in 0..REGISTERS {
                line.written[index + 1][register] =
                    if line.writes[index][register].is_some() { Some(name(index)) } else { line.written[index][register] };
            }
        }
        line
    }

    // ---------------------------------------- the definitions of Scene.lean ----

    /// `undoLen`: the greatest number that a mark among the first `count` events gives a change.
    pub fn undone(&self, count: usize, change: usize) -> u32 {
        self.undone[count][change]
    }

    /// `visible`.
    pub fn counts(&self, count: usize, change: usize) -> bool {
        change < count && self.change[change] && self.undone(count, change) % 2 == 0
    }

    /// `winner`.
    pub fn winner(&self, count: usize, register: usize) -> Option<usize> {
        let mut newest = None;
        for change in 0..count {
            if self.counts(count, change) && self.writes[change][register].is_some() {
                newest = Some(change);
            }
        }
        newest
    }

    /// `read`.
    pub fn read(&self, count: usize, register: usize) -> Option<V> {
        self.winner(count, register).and_then(|change| self.writes[change][register].unwrap())
    }

    /// `touches`.
    pub fn touches(&self, index: usize, register: usize) -> bool {
        self.writes[index][register].is_some()
            || (0..index).any(|change| self.marks[index][change] > 0 && self.writes[change][register].is_some())
    }

    /// Whether a change goes on with the step of the event before it, in the scope of Undo.
    pub fn goes_on(&self, change: usize) -> bool {
        change > 1 && change < N && self.change[change] && self.change[change - 1] && self.step[change] == self.step[change - 1]
    }

    /// Whether every mark names whole steps, as the presses make them (`a_press_marks_whole_steps`).
    pub fn is_whole(&self) -> bool {
        (0..self.count).all(|mark| {
            (2..mark).all(|change| {
                !self.goes_on(change) || (self.marks[mark][change] > 0) == (self.marks[mark][change - 1] > 0)
            })
        })
    }

    /// The saved scene of the first `count` events, in whatever order its registers lie.
    pub fn winners(&self, count: usize) -> Winners<K> {
        let mut winners = List::new();
        let turned: bool = kani::any();
        for index in 0..REGISTERS {
            let register = if turned { REGISTERS - 1 - index } else { index };
            if (0..count).any(|change| self.writes[change][register].is_some()) {
                winners.push((register as K, self.winner(count, register).map(name)));
            }
        }
        winners
    }
}

/// The `place`th index below `below` that `has` says yes to.
fn nth(place: usize, below: usize, has: impl Fn(usize) -> bool) -> Option<usize> {
    let mut left = place;
    for index in 0..below {
        if has(index) {
            if left == 0 {
                return Some(index);
            }
            left -= 1;
        }
    }
    None
}

impl Past<K, V> for Line {
    fn head(&self, event: Address) -> Head {
        let index = place(event);
        Head {
            follows: version(index),
            depth: index as u64 + 1,
            view: View::MAIN,
            origin: Origin {
                actor: Actor::PERSON,
                request: Request(self.request[index] as Word),
                task: None,
                step: Step(self.step[index] as Word),
            },
            change: self.change[index],
        }
    }

    fn written(&self, event: Address, at: usize) -> Option<K> {
        let index = place(event);
        nth(at, REGISTERS, |register| self.writes[index][register].is_some()).map(|register| register as K)
    }

    fn given(&self, event: Address, register: &K) -> Option<V> {
        self.writes[place(event)][*register as usize].flatten()
    }

    fn behind(&self, event: Address, at: usize) -> Option<K> {
        let index = place(event);
        nth(at, REGISTERS, |register| self.reads[index][register]).map(|register| register as K)
    }

    fn marked(&self, event: Address, at: usize) -> Option<(Address, u32)> {
        let index = place(event);
        nth(at, N, |change| self.marks[index][change] > 0).map(|change| (name(change), self.marks[index][change]))
    }

    fn writer(&self, at: Version, register: &K) -> Version {
        self.written[length(at)][*register as usize]
    }

    fn undone(&self, at: Version, change: Address) -> u32 {
        Line::undone(self, length(at), place(change))
    }
}
