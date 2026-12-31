//! Four packages, of which either side and the version that both came from hold any, at any pin and number. Each side has five
//! needs that are shared out among them in any way, so the packages are up to four groups. Two are used, and a part of the
//! project's own needs one.
//!
//! The packages are called 0 to 3, mine in that order and theirs in the other. The rule only asks whether two names are the same.
//! A package that a side does not hold stands there as one of the project's own, which a meet does not look at.

use crate::any_below;
use crate::part_plan::{Any, Files, Line, any_of, some};
use crate::protocol::{
    PartAdded, PartHash, PartLine, PartLock, PartMeeting, PartMet, PartNeed, PartPin, PartPlaces, PartSide, part_grouped,
    part_meet, part_met,
};

/// A package at any pin, or none.
fn any_line() -> Option<PartPin> {
    if kani::any() { Some(PartPin(PartHash(kani::any()))) } else { None }
}

/// Which side asks makes no difference, and what comes out is what one of the two has. For all pins.
#[kani::proof]
#[kani::unwind(33)]
fn both_devices_come_to_the_same() {
    let (mine, theirs, base) = (any_line(), any_line(), any_line());
    let met = part_met(mine, theirs, base);
    assert!(met == part_met(theirs, mine, base));
    if let PartMet::Settled(line) = met {
        assert!(line == mine || line == theirs);
    }
}

/// No change is lost without a word: whoever changed a package alone has it their way, and the two clash exactly when both
/// changed it, each in another way.
#[kani::proof]
#[kani::unwind(33)]
fn no_change_is_lost() {
    let (mine, theirs, base) = (any_line(), any_line(), any_line());
    let met = part_met(mine, theirs, base);
    assert!((met == PartMet::Differs) == (mine != base && theirs != base && mine != theirs));
    if mine != base && theirs == base {
        assert!(met == PartMet::Settled(mine));
    }
}

const LINES: usize = 4;
const NEEDS: usize = 5;
type Meeting<'a> = PartMeeting<'a, u8, u8, Files>;

struct World {
    base: Any<LINES, 0>,
    mine: Any<LINES, NEEDS>,
    theirs: Any<LINES, NEEDS>,
    own: [PartNeed<u8, u8>; 1],
    used: [u8; 2],
    chosen: [(u8, PartSide); 1],
}

fn any_side<const COUNT: usize>(names: [u8; LINES]) -> Any<LINES, COUNT> {
    let lines = names.map(|name| {
        let added = PartAdded { pin: kani::any(), number: kani::any(), files: Files(0) };
        PartLine { name, added: if kani::any() { Some(added) } else { None } }
    });
    let needs = kani::any::<[(u8, u8, u8); COUNT]>().map(|(by, name, pin)| {
        kani::assume((by as usize) < LINES && (name as usize) < LINES);
        PartNeed { by, name, pin: Some(pin) }
    });
    for need in &needs {
        let by = some(&lines, |line| line.name == need.by && line.added.is_some());
        kani::assume(!by || some(&lines, |line| line.name == need.name && line.pin() == need.pin));
    }
    Any { lines, needs }
}

fn any_world() -> World {
    let (mine, theirs) = ([0, 1, 2, 3], [3, 2, 1, 0]);
    let side = if kani::any() { PartSide::Mine } else { PartSide::Theirs };
    let own = PartNeed { by: kani::any(), name: kani::any(), pin: None };
    World {
        base: any_side(mine),
        mine: any_side(mine),
        theirs: any_side(theirs),
        own: [own],
        used: kani::any(),
        chosen: [(kani::any(), side)],
    }
}

impl World {
    fn meet(&self) -> Meeting<'_> {
        part_meet(self.base.lock(), self.mine.lock(), self.theirs.lock(), &self.own, &self.used, &self.chosen)
    }

    fn is_used(&self, name: u8) -> bool {
        some(&self.used, |used| *used == name) || self.own[0].name == name
    }
}

/// The pin of a package that was added.
fn pin(lines: &[Line], name: u8) -> Option<u8> {
    let (mut pin, mut at) = (None, 0);
    while at < lines.len() {
        if lines[at].name == name && lines[at].added.is_some() {
            pin = lines[at].pin();
        }
        at += 1;
    }
    pin
}

/// Whether the new lock file has a line of this name like this. It never has two.
fn there(meeting: &Meeting, name: u8, like: impl Fn(&Line) -> bool) -> bool {
    let (mut count, mut fits) = (0_u8, false);
    let mut look = |lines: &[Line], from: usize| {
        let mut at = 0;
        while at < lines.len() {
            let is = meeting.stays[from + at] && lines[at].name == name;
            assert!(!is || lines[at].added.is_some());
            count += is as u8;
            fits |= is && like(&lines[at]);
            at += 1;
        }
    };
    look(meeting.mine.lines, 0);
    look(meeting.theirs.lines, meeting.mine.lines.len());
    assert!(count <= 1, "a lock file has a package once");
    fits
}

/// What comes out is closed, and is made of lines of the two.
#[kani::proof]
#[kani::unwind(10)]
#[kani::stub(part_grouped, any_grouped)]
fn what_meets_is_closed() {
    let world = any_world();
    let meeting = world.meet();
    let mut check = |lines: &[Line], from: usize, needs: &[PartNeed<u8, u8>]| {
        let need = any_of(needs);
        let mut at = 0;
        let mut by = false;
        while at < lines.len() {
            by |= meeting.stays[from + at] && lines[at].name == need.by;
            at += 1;
        }
        if by {
            assert!(there(&meeting, need.name, |line| need.pin.is_none() || line.pin() == need.pin));
        }
    };
    if kani::any() {
        check(&world.mine.lines, 0, &world.mine.needs);
    } else {
        check(&world.theirs.lines, LINES, &world.theirs.needs);
    }
}

/// Two packages of one side of which one needs the other are in one group, and so are the two lines of one package. So no question
/// parts them.
#[kani::proof]
#[kani::unwind(10)]
fn what_needs_each_other_goes_together() {
    let (mine, theirs) = (any_side::<NEEDS>([0, 1, 2, 3]), any_side::<NEEDS>([3, 2, 1, 0]));
    let group = part_grouped(mine.lock(), theirs.lock());
    assert!(keeps_together(mine.lock(), theirs.lock(), &group));
}

/// What a grouping has to keep, for one need and one package of any.
fn keeps_together<N: PartialEq, P, F>(mine: PartLock<N, P, F>, theirs: PartLock<N, P, F>, group: &PartPlaces) -> bool {
    let (count, mut keeps, mut at) = (mine.lines.len(), true, 0);
    while at < count {
        let mut other = 0;
        while other < theirs.lines.len() {
            keeps &= mine.lines[at].name != theirs.lines[other].name || group[at] == group[count + other];
            other += 1;
        }
        at += 1;
    }
    let mut side = |lock: PartLock<N, P, F>, from: usize| {
        let mut need = 0;
        while need < lock.needs.len() {
            let (mut by, mut name, mut at) = (None, None, 0);
            while at < lock.lines.len() {
                by = if lock.lines[at].name == lock.needs[need].by { Some(group[from + at]) } else { by };
                name = if lock.lines[at].name == lock.needs[need].name { Some(group[from + at]) } else { name };
                at += 1;
            }
            keeps &= by.is_none() || name.is_none() || by == name;
            need += 1;
        }
    };
    side(mine, 0);
    side(theirs, count);
    keeps
}

/// Any grouping that keeps together what `what_needs_each_other_goes_together` proves. It stands in for the real one below.
fn any_grouped<N: PartialEq, P: Copy + PartialEq, F>(mine: PartLock<N, P, F>, theirs: PartLock<N, P, F>) -> PartPlaces {
    let (mut group, mut at) = (PartPlaces::new(), 0);
    while at < 2 * LINES {
        group.push(any_below(2 * LINES));
        at += 1;
    }
    kani::assume(keeps_together(mine, theirs, &group));
    group
}

/// Of any package: the side that changed it has its way, unless it is used or its group had to be taken from one side. Then that
/// is all that side has, and it is a side with everything that is used if there is one. The person is asked if both are, or none
/// is. What is used stays, or is named as missing.
#[kani::proof]
#[kani::unwind(10)]
#[kani::stub(part_grouped, any_grouped)]
fn each_package_is_as_somebody_left_it() {
    let world = any_world();
    let meeting = world.meet();
    // One line of one side, of a package that it holds.
    let at = any_below(2 * LINES);
    let (mut name, mut group, mut whole, mut is_mine, mut asks, mut alone) = (0, 0, false, false, false, false);
    let mut slot = 0;
    while slot < 2 * LINES {
        if slot == at {
            let line = if slot < LINES { &world.mine.lines[slot] } else { &world.theirs.lines[slot - LINES] };
            kani::assume(line.added.is_some());
            name = line.name;
            (group, whole, is_mine) = (meeting.group[slot], meeting.whole[slot], meeting.is_mine[slot]);
            (asks, alone) = (meeting.asks[slot], meeting.alone[slot]);
        }
        slot += 1;
    }
    let (mine, theirs, base) = (pin(&world.mine.lines, name), pin(&world.theirs.lines, name), pin(&world.base.lines, name));
    let is = |pin: Option<u8>| match pin {
        Some(pin) => there(&meeting, name, |line| line.pin() == Some(pin)),
        None => !there(&meeting, name, |_| true),
    };
    // What the group lacks on either side.
    let (mut without_mine, mut without_theirs, mut answered, mut slot) = (false, false, false, 0);
    while slot < 2 * LINES {
        let other = if slot < LINES { world.mine.lines[slot].name } else { world.theirs.lines[slot - LINES].name };
        if meeting.group[slot] == group {
            let (in_mine, in_theirs) = (pin(&world.mine.lines, other).is_some(), pin(&world.theirs.lines, other).is_some());
            without_mine |= world.is_used(other) && !in_mine && in_theirs;
            without_theirs |= world.is_used(other) && in_mine && !in_theirs;
            answered |= world.chosen[0].0 == other;
        }
        slot += 1;
    }
    if whole {
        assert!(is(if is_mine { mine } else { theirs }));
        if without_mine != without_theirs {
            assert!(is_mine == without_theirs && !asks);
        } else {
            assert!(asks == !answered && is_mine == (answered && world.chosen[0].1 == PartSide::Mine));
        }
    } else {
        assert!(!asks && (mine == theirs || mine == base || theirs == base));
        let changed = if theirs == base { mine } else { theirs };
        assert!(is(if changed.is_none() && world.is_used(name) { mine.or(theirs) } else { changed }));
    }
    if world.is_used(name) && !there(&meeting, name, |_| true) {
        assert!(whole && without_mine && without_theirs);
        // So the question named it, and so does `missing`.
        assert!(alone);
    }
}

/// Where only one side changed anything, and holds what is used, the project is that side's and nobody is asked.
///
/// A pin covers what its package needs, so a package that both hold at one pin needs the same on both.
#[kani::proof]
#[kani::unwind(10)]
#[kani::stub(part_grouped, any_grouped)]
fn one_side_alone_has_its_way() {
    let world = any_world();
    for line in &world.theirs.lines {
        kani::assume(pin(&world.base.lines, line.name) == pin(&world.theirs.lines, line.name));
        kani::assume(!world.is_used(line.name) || line.added.is_none() || pin(&world.mine.lines, line.name).is_some());
    }
    for line in &world.base.lines {
        kani::assume(pin(&world.base.lines, line.name) == pin(&world.theirs.lines, line.name));
    }
    for need in &world.theirs.needs {
        let by = pin(&world.theirs.lines, need.by);
        let is_same = by.is_some() && by == pin(&world.mine.lines, need.by);
        kani::assume(!is_same || pin(&world.mine.lines, need.name) == need.pin);
    }
    let meeting = world.meet();
    let line = any_of(&world.mine.lines);
    assert!(line.added.is_none() || there(&meeting, line.name, |new| new.pin() == line.pin()));
    let line = any_of(&world.theirs.lines);
    let mine = pin(&world.mine.lines, line.name);
    assert!(mine.is_some() || !there(&meeting, line.name, |_| true));
    let at = any_below(2 * LINES);
    assert!(!meeting.asks[at] && !meeting.whole[at]);
}
