use super::line::*;
use crate::protocol::scene::*;

/// Every event that the owner can have made is taken in again after the one before it.
#[kani::proof]
#[kani::unwind(5)]
fn what_was_landed_is_taken_in_again() {
    let line = Line::any(N);
    kani::assume(line.count > 0);
    assert!(admits(&line, version(line.count - 1), name(line.count - 1)));
}

/// A line whose last event can say anything at all.
struct Damaged {
    line: Line,
    follows: usize,
    depth: u64,
}

impl Past<K, V> for Damaged {
    fn head(&self, event: Address) -> Head {
        let mut head = self.line.head(event);
        if place(event) + 1 == self.line.count {
            head.follows = version(self.follows);
            head.depth = self.depth;
        }
        head
    }
    fn written(&self, event: Address, at: usize) -> Option<K> {
        self.line.written(event, at)
    }
    fn given(&self, event: Address, register: &K) -> Option<V> {
        self.line.given(event, register)
    }
    fn behind(&self, event: Address, at: usize) -> Option<K> {
        self.line.behind(event, at)
    }
    fn marked(&self, event: Address, at: usize) -> Option<(Address, u32)> {
        self.line.marked(event, at)
    }
    fn writer(&self, at: Version, register: &K) -> Version {
        self.line.writer(at, register)
    }
    fn undone(&self, at: Version, change: Address) -> u32 {
        Past::undone(&self.line, at, change)
    }
}

/// An event that is taken in follows the view's newest event, is one deeper, says something, and marks only changes that
/// the view has, each with the next number. Whatever else the log holds is not taken in (H3, H33).
#[kani::proof]
#[kani::unwind(5)]
fn nothing_else_is_taken_in() {
    let mut line = Line::any(N);
    kani::assume(line.count > 0);
    let last = line.count - 1;
    if !line.change[last] {
        line.marks[last] = kani::any();
    }
    let damaged = Damaged { line, follows: crate::any_below(N), depth: kani::any() };
    let line = &damaged.line;
    let mut good = damaged.follows == last && damaged.depth == last as u64 + 1;
    if !line.change[last] {
        let mut some = false;
        for change in 0..N {
            let times = line.marks[last][change];
            good &= times == 0 || (change < last && line.change[change] && times == line.undone(last, change) + 1);
            some |= times > 0;
        }
        good &= some;
    }
    assert!(admits(&damaged, version(last), name(last)) == good);
}

/// A saved draft is kept only while it can still be the edit it was: its change is not in the log, the work in its view goes
/// on, and what it is on reads as it did. It is never what the main view begins with.
#[kani::proof]
#[kani::unwind(5)]
fn a_draft_is_recorded_once_or_dropped() {
    let line = Line::any(N);
    let (base, ends): (usize, bool) = (crate::any_below(N + 1), kani::any());
    let (register, seen, request): (usize, Option<V>, u8) = (crate::any_below(REGISTERS), kani::any(), kani::any());
    let mut state = State::<K, V>::default();
    state.views = List::new();
    let mut shown = Shown::main();
    shown.newest = version(line.count);
    shown.winners = line.winners(line.count);
    shown.end = if ends { Some(End::GivenUp) } else { None };
    state.views.push(shown);
    let mut before = List::new();
    before.push((register as K, seen));
    let view = if kani::any() { View::MAIN } else { View(5) };
    let draft = Draft { view, base: version(base), request: Request(request as Word), now: before.clone(), before };
    // A version that the log does not have comes after none of its events.
    let since = if base <= line.count { base } else { 0 };
    let recorded = (since..line.count).any(|event| line.request[event] == request);
    // The main view begins with the plain files.
    let good = view == View::MAIN && line.count > 0 && !ends && !recorded && line.read(line.count, register) == seen;
    assert!(keeps_draft(&state, &line, &draft) == good);
}
