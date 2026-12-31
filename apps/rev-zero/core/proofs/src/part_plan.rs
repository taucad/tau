//! Four packages in the lock file and four in the library, in any order, with six needs in each that are shared out in any way: a
//! package may have none or all, and they may lie three deep or in a circle. Any numbers, any pins and any count of files. A
//! project with fewer packages is one with lines that nobody asks for or needs. A name and a pin are a byte here, because the
//! rules only ask whether two are the same.
//!
//! The lock file before is any that is closed. Whether the plan leaves it closed is asked with one need that Kani picks, and not
//! with the rule's own check. That nothing in it needs itself is asked of `part_circle` alone, which every plan that brings in
//! something new ends with, and there of four packages.

use crate::any_below;
use crate::protocol::{
    PART_FILES_MOST, PartAdded, PartAsk, PartFiles, PartLine, PartLock, PartMarks, PartNeed, PartPlan, PartRefused, PartSource, PartStep, part_circle,
    part_plan,
};

/// How many files a package has, and nothing about them.
#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) struct Files(usize);

impl PartFiles for Files {
    fn count(&self) -> usize {
        self.0
    }
}

pub(crate) type Line = PartLine<u8, u8, Files>;
const ROOM: usize = 8;
type Plan<'a> = PartPlan<'a, u8, u8, Files>;

/// Names that differ, in any order.
pub(crate) fn any_names<const COUNT: usize>() -> [u8; COUNT] {
    let names: [u8; COUNT] = kani::any();
    for at in 0..COUNT {
        for other in 0..at {
            kani::assume(names[at] != names[other]);
        }
    }
    names
}

pub(crate) struct Any<const LINES: usize, const NEEDS: usize> {
    lines: [Line; LINES],
    needs: [PartNeed<u8, u8>; NEEDS],
}

impl<const LINES: usize, const NEEDS: usize> Any<LINES, NEEDS> {
    pub(crate) fn lock(&self) -> PartLock<'_, u8, u8, Files> {
        PartLock { lines: &self.lines, needs: &self.needs }
    }
}

/// Any lock file, or with `own` false any library, which has no parts of somebody's own.
pub(crate) fn any_lock<const LINES: usize, const NEEDS: usize>(own: bool) -> Any<LINES, NEEDS> {
    let lines = any_names::<LINES>().map(|name| {
        let added = PartAdded { pin: kani::any(), number: kani::any(), files: Files(any_below(PART_FILES_MOST + 100)) };
        PartLine { name, added: if own && kani::any() { None } else { Some(added) } }
    });
    let needs: [(u8, u8, u8); NEEDS] = kani::any();
    let needs = needs.map(|(by, name, pin)| {
        let owned = lines.iter().any(|line| line.name == by && line.added.is_none());
        PartNeed { by, name, pin: if owned { None } else { Some(pin) } }
    });
    Any { lines, needs }
}

fn has(lines: &[Line], name: u8) -> bool {
    lines.iter().any(|line| line.name == name)
}

pub(crate) fn assume_closed(lock: PartLock<u8, u8, Files>) {
    for need in lock.needs {
        let met = lock.lines.iter().any(|line| line.name == need.name && (need.pin.is_none() || line.pin() == need.pin));
        kani::assume(met || !has(lock.lines, need.by));
    }
}

/// Whether the new lock file has this package, like this. It never has it twice.
fn there(plan: &Plan, name: u8, like: impl Fn(&Line) -> bool) -> bool {
    let (mut count, mut fits) = (0_u8, false);
    let mut look = |lines: &[Line], stays: &PartMarks| {
        let mut at = 0;
        while at < lines.len() {
            let is = stays[at] && lines[at].name == name;
            count += is as u8;
            fits |= is && like(&lines[at]);
            at += 1;
        }
    };
    look(plan.held.lines, &plan.kept);
    look(plan.new.lines, &plan.taken);
    assert!(count <= 1, "a lock file has a package once");
    fits
}

/// One of the list, any one, by value.
fn any_of<T: Clone>(list: &[T]) -> T {
    let pick = any_below(list.len());
    let (mut picked, mut at) = (list[0].clone(), 1);
    while at < list.len() {
        if at == pick {
            picked = list[at].clone();
        }
        at += 1;
    }
    picked
}

/// Whatever any line needs is there, at the pin needed.
fn check_closed(plan: &Plan) {
    let mut check = |lines: &[Line], stays: &PartMarks, needs: &[PartNeed<u8, u8>]| {
        let need = any_of(needs);
        let mut by = false;
        let mut at = 0;
        while at < lines.len() {
            by |= stays[at] && lines[at].name == need.by;
            at += 1;
        }
        if by {
            assert!(there(plan, need.name, |line| need.pin.is_none() || line.pin() == need.pin));
        }
    };
    if kani::any() {
        check(plan.held.lines, &plan.kept, plan.held.needs);
    } else {
        check(plan.new.lines, &plan.taken, plan.new.needs);
    }
}

/// What the check for circles could answer.
fn any_circle<'a, N: PartialEq, P, F>(
    held: PartLock<'a, N, P, F>,
    _: &PartMarks,
    _: PartLock<'a, N, P, F>,
    _: &PartMarks,
) -> Option<&'a N> {
    if kani::any() { Some(&held.lines[0].name) } else { None }
}

/// Adding and updating leave a closed lock file, in which only what was asked for or was not there is another line, and nothing
/// goes back.
#[kani::proof]
#[kani::unwind(7)]
#[kani::stub(crate::protocol::part_circle, any_circle)]
fn taking_changes_only_what_it_may() {
    let (before, library) = (any_lock::<4, 6>(true), any_lock::<4, 6>(false));
    assume_closed(before.lock());
    let asked: [u8; 2] = kani::any();
    let Ok(plan) = part_plan(before.lock(), library.lock(), &[], PartAsk::Take(&asked)) else { return };
    check_closed(&plan);
    let line = any_of(&before.lines);
    // So what the scene uses stays too.
    assert!(there(&plan, line.name, |new| match (&line.added, &new.added) {
        // Only its own files go under its number.
        (Some(old), Some(new)) => old == new || asked.contains(&line.name) && new.number > old.number && new.pin != old.pin,
        // A part of the project's own is never written over.
        (None, None) => true,
        _ => false,
    }));
}

/// What needs itself is found, with its name, and nothing else is.
#[kani::proof]
#[kani::unwind(6)]
fn a_circle_is_found() {
    let (held, new) = (any_lock::<2, 3>(true), any_lock::<2, 2>(true));
    let (mut kept, mut taken) = (PartMarks::new(), PartMarks::new());
    let lines = [&held.lines[0], &held.lines[1], &new.lines[0], &new.lines[1]];
    let marks: [bool; 4] = kani::any();
    for at in 0..4 {
        if at < 2 { kept.push(marks[at]) } else { taken.push(marks[at]) }
        for other in 0..at {
            kani::assume(!marks[at] || !marks[other] || lines[at].name != lines[other].name);
        }
    }
    // Which leads to which, straight and then through others.
    let mut leads = [[false; 4]; 4];
    for from in 0..4 {
        for to in 0..4 {
            let mut needs = false;
            for need in 0..3 {
                needs |= from < 2 && held.needs[need].by == lines[from].name && held.needs[need].name == lines[to].name;
            }
            for need in 0..2 {
                needs |= from >= 2 && new.needs[need].by == lines[from].name && new.needs[need].name == lines[to].name;
            }
            leads[from][to] = needs && marks[from] && marks[to];
        }
    }
    for through in 0..4 {
        for from in 0..4 {
            for to in 0..4 {
                leads[from][to] |= leads[from][through] && leads[through][to];
            }
        }
    }
    let circle = part_circle(held.lock(), &kept, new.lock(), &taken).copied();
    let mut fits = false;
    for at in 0..4 {
        fits |= leads[at][at] && (circle.is_none() || circle == Some(lines[at].name));
    }
    assert!(circle.is_some() == fits);
}
