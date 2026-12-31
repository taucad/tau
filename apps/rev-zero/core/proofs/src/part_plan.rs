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
    PART_FILES_MOST, PartAdded, PartAsk, PartFiles, PartLine, PartLock, PartMarks, PartNeed, PartPlan, PartRefused, PartSource,
    PartStep, part_circle, part_plan,
};

/// How many files a package has, and nothing about them.
#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) struct Files(pub(crate) usize);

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
    pub(crate) lines: [Line; LINES],
    pub(crate) needs: [PartNeed<u8, u8>; NEEDS],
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
        let owned = some(&lines, |line| line.name == by && line.added.is_none());
        PartNeed { by, name, pin: if owned { None } else { Some(pin) } }
    });
    Any { lines, needs }
}

/// Whether one of them is like this.
pub(crate) fn some<T>(list: &[T], like: impl Fn(&T) -> bool) -> bool {
    let (mut found, mut at) = (false, 0);
    while at < list.len() {
        found |= like(&list[at]);
        at += 1;
    }
    found
}

pub(crate) fn has(lines: &[Line], name: u8) -> bool {
    some(lines, |line| line.name == name)
}

pub(crate) fn assume_closed(lock: PartLock<u8, u8, Files>) {
    for need in lock.needs {
        let met = some(lock.lines, |line| line.name == need.name && (need.pin.is_none() || line.pin() == need.pin));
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
pub(crate) fn any_of<T: Clone>(list: &[T]) -> T {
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

/// Adding and updating leave a closed lock file.
#[kani::proof]
#[kani::unwind(7)]
#[kani::stub(crate::protocol::part_circle, any_circle)]
fn taking_leaves_it_closed() {
    let (before, library) = (any_lock::<4, 6>(true), any_lock::<4, 6>(false));
    assume_closed(before.lock());
    let asked: [u8; 2] = kani::any();
    if let Ok(plan) = part_plan(before.lock(), library.lock(), &[], PartAsk::Take(&asked)) {
        check_closed(&plan);
    }
}

/// They change only what was asked for, and nothing goes back.
#[kani::proof]
#[kani::unwind(7)]
#[kani::stub(crate::protocol::part_circle, any_circle)]
fn taking_changes_only_what_was_asked_for() {
    let (before, library) = (any_lock::<4, 6>(true), any_lock::<4, 6>(false));
    assume_closed(before.lock());
    let asked: [u8; 2] = kani::any();
    let Ok(plan) = part_plan(before.lock(), library.lock(), &[], PartAsk::Take(&asked)) else { return };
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
        if at < 2 {
            kept.push(marks[at])
        } else {
            taken.push(marks[at])
        }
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

/// A library that is sound, and has nothing too large, gives whatever is asked for to a project that has nothing of it yet. It
/// comes with what it needs, and with nothing else.
#[kani::proof]
#[kani::unwind(6)]
#[kani::stub(crate::protocol::part_circle, no_circle)]
fn a_new_project_gets_what_it_asks_for() {
    let (before, library) = (any_lock::<1, 1>(false), any_lock::<4, 4>(false));
    assume_closed(library.lock());
    let mut files = 0;
    for line in &library.lines {
        files += line.added.as_ref().unwrap().files.0;
        kani::assume(!has(&before.lines, line.name));
    }
    kani::assume(files <= PART_FILES_MOST);
    kani::assume(before.needs[0].by != before.lines[0].name);
    let asked = [any_of(&library.lines).name];
    let plan = part_plan(before.lock(), library.lock(), &[], PartAsk::Take(&asked));
    let plan = plan.unwrap();
    assert!(there(&plan, asked[0], |_| true) && plan.kept[0]);
    let line = any_of(&library.lines).name;
    if there(&plan, line, |_| true) && line != asked[0] {
        let mut needed = false;
        for need in &library.needs {
            needed |= need.name == line && there(&plan, need.by, |_| true);
        }
        assert!(needed);
    }
}

fn no_circle<'a, N: PartialEq, P, F>(
    _: PartLock<'a, N, P, F>,
    _: &PartMarks,
    _: PartLock<'a, N, P, F>,
    _: &PartMarks,
) -> Option<&'a N> {
    None
}

/// What the library has is taken as it is, and a refusal says something true of the package it names.
#[kani::proof]
#[kani::unwind(5)]
#[kani::stub(crate::protocol::part_circle, any_circle)]
fn a_refusal_is_true() {
    let (before, library) = (any_lock::<2, 2>(true), any_lock::<3, 3>(false));
    assume_closed(before.lock());
    let asked: [u8; 1] = kani::any();
    let offers = |name: u8, like: &dyn Fn(&Line, Option<&Line>) -> bool| {
        let mut fits = false;
        for line in &library.lines {
            if line.name == name {
                let mut old = None;
                for held in &before.lines {
                    old = if held.name == name { Some(held) } else { old };
                }
                fits = like(line, old);
            }
        }
        fits
    };
    let number = |line: &Line| line.added.as_ref().map(|added| added.number);
    match part_plan(before.lock(), library.lock(), &[], PartAsk::Take(&asked)) {
        Ok(plan) => {
            assert!(plan.new == library.lock() && plan.held == before.lock());
            assert!(offers(asked[0], &|line, _| there(&plan, asked[0], |new| new.pin() == line.pin())));
        }
        Err(PartRefused::NotThere(name)) => assert!(*name == asked[0] && !has(&library.lines, *name)),
        Err(PartRefused::Own(name)) => assert!(offers(*name, &|_, old| old.is_some_and(|old| old.added.is_none()))),
        Err(PartRefused::Moves(name)) => {
            assert!(*name != asked[0] && offers(*name, &|line, old| old.is_some_and(|old| old.pin() != line.pin())));
        }
        Err(PartRefused::Older(name)) => assert!(offers(*name, &|line, old| number(line) < number(old.unwrap()))),
        Err(PartRefused::Differs(name)) => {
            assert!(offers(*name, &|line, old| number(line) == number(old.unwrap()) && line.pin() != old.unwrap().pin()));
        }
        Err(PartRefused::Open { name, need }) => {
            let needs = |needs: &[PartNeed<u8, u8>]| some(needs, |one| one.by == *name && one.name == *need);
            assert!(needs(&before.needs) || needs(&library.needs));
        }
        Err(PartRefused::TooMany(_)) => {
            let files = library.lines.iter().map(|line| line.added.as_ref().unwrap().files.0).sum::<usize>();
            assert!(files > PART_FILES_MOST);
        }
        Err(PartRefused::Circle(_)) => {}
        Err(PartRefused::NotHeld(_) | PartRefused::Needed { .. } | PartRefused::Used(_) | PartRefused::Lost(_)) => {
            unreachable!("not of an add")
        }
    }
}

/// Dropping takes away one line and leaves the rest closed. It is refused exactly when something needs the package or the scene
/// uses it, or it is not there.
#[kani::proof]
#[kani::unwind(7)]
fn dropping_takes_only_what_nobody_misses() {
    let before = any_lock::<4, 6>(true);
    assume_closed(before.lock());
    let (used, name): ([u8; 2], u8) = kani::any();
    match part_plan(before.lock(), before.lock(), &used, PartAsk::Drop(&name)) {
        Ok(plan) => {
            check_kept_closed(&plan);
            let line = any_of(&before.lines).name;
            assert!(there(&plan, line, |_| true) == (line != name));
            assert!(!used.contains(&name) && has(&before.lines, name));
            assert!(plan.new.lines.is_empty() && matches!(plan.step, Some(PartStep::Remove(gone)) if *gone == name));
        }
        Err(PartRefused::NotHeld(which)) => assert!(*which == name && !has(&before.lines, name)),
        Err(PartRefused::Used(which)) => assert!(*which == name && used.contains(&name)),
        Err(PartRefused::Needed { name: which, by }) => {
            assert!(*which == name && *by != name);
            assert!(some(&before.needs, |need| need.by == *by && need.name == name));
        }
        Err(_) => unreachable!("not of a drop"),
    }
}

/// [`check_closed`] of a plan that has nothing new.
fn check_kept_closed(plan: &Plan) {
    let need = any_of(plan.held.needs);
    if there(plan, need.by, |_| true) {
        assert!(there(plan, need.name, |line| need.pin.is_none() || line.pin() == need.pin));
    }
}

/// Making a part one's own adds a line that is held to nothing. Every other line stays, the part's own too, and the lock file is
/// closed.
#[kani::proof]
#[kani::unwind(7)]
#[kani::stub(crate::protocol::part_circle, any_circle)]
fn making_it_yours_leaves_the_part() {
    let (before, own) = (any_lock::<4, 5>(true), any_lock::<1, 2>(true));
    assume_closed(before.lock());
    let name: u8 = kani::any();
    let copy = own.lines[0].name;
    match part_plan(before.lock(), before.lock(), &[], PartAsk::MakeYours { name: &name, own: own.lock() }) {
        Ok(plan) => {
            check_closed(&plan);
            assert!(there(&plan, any_of(&before.lines).name, |_| true));
            assert!(there(&plan, copy, |line| line.added.is_none()) && !has(&before.lines, copy));
            assert!(there(&plan, name, |line| line.added.is_some()));
            assert!(matches!(plan.step, Some(PartStep::Copy { name: from, to }) if *from == name && *to == copy));
        }
        Err(PartRefused::NotHeld(which)) => assert!(*which == name && !has(&before.lines, name)),
        Err(PartRefused::Own(which)) => assert!(*which == name || *which == copy),
        Err(PartRefused::Open { name: which, .. }) => assert!(*which == copy, "only what is new can lack something"),
        Err(PartRefused::Circle(_)) => {}
        Err(_) => unreachable!("not of an own copy"),
    }
}

/// Putting back changes no line. The files are those of the pin, from wherever they are first found.
#[kani::proof]
#[kani::unwind(7)]
fn putting_back_changes_no_line() {
    let (before, library) = (any_lock::<4, 1>(true), any_lock::<4, 1>(false));
    let (name, history, saved): (u8, bool, bool) = kani::any();
    let line = before.lines.iter().find(|line| line.name == name);
    let pinned = |line: &Line| some(&library.lines, |offer| offer.name == name && offer.pin() == line.pin());
    match part_plan(before.lock(), library.lock(), &[], PartAsk::PutBack { name: &name, history, saved }) {
        Ok(plan) => {
            assert!(there(&plan, any_of(&before.lines).name, |_| true) && plan.new.lines.is_empty());
            let Some(PartStep::Write { line: written, from }) = plan.step else { panic!("one folder") };
            assert!(line.is_some_and(|line| core::ptr::eq(line, written)));
            assert!(match from {
                PartSource::History => history,
                PartSource::Saved => !history && saved,
                PartSource::Library => !history && !saved && pinned(written),
            });
        }
        Err(PartRefused::NotHeld(_)) => assert!(line.is_none()),
        Err(PartRefused::Own(_)) => assert!(line.unwrap().added.is_none()),
        Err(PartRefused::Lost(_)) => assert!(!history && !saved && !pinned(line.unwrap())),
        Err(_) => unreachable!("not of putting back"),
    }
}
