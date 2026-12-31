//! Four packages in each of two lock files and in the one that both came from, in any order and under any names, so that they
//! are the same packages or others. Each lock file has five needs that are shared out in any way. Two packages are used, and one
//! is needed by a part of the project's own.

use crate::any_below;
use crate::part_plan::{Any, Files, Line, any_lock, any_of, assume_closed, some};
use crate::protocol::{PartHash, PartMeeting, PartMet, PartNeed, PartPin, PartSide, part_meet, part_met};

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
    base: Any<LINES, 1>,
    mine: Any<LINES, NEEDS>,
    theirs: Any<LINES, NEEDS>,
    own: [PartNeed<u8, u8>; 1],
    used: [u8; 2],
    chosen: [(u8, PartSide); 1],
}

fn any_world() -> World {
    let side = if kani::any() { PartSide::Mine } else { PartSide::Theirs };
    let own = PartNeed { by: kani::any(), name: kani::any(), pin: None };
    let world = World {
        base: any_lock(true),
        mine: any_lock(true),
        theirs: any_lock(true),
        own: [own],
        used: kani::any(),
        chosen: [(kani::any(), side)],
    };
    assume_closed(world.mine.lock());
    assume_closed(world.theirs.lock());
    world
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

/// Two packages of one side of which one needs the other are in one group, so no question parts them.
#[kani::proof]
#[kani::unwind(10)]
fn what_needs_each_other_goes_together() {
    let world = any_world();
    let meeting = world.meet();
    let (lines, from, needs) =
        if kani::any() { (&world.mine.lines, 0, &world.mine.needs) } else { (&world.theirs.lines, LINES, &world.theirs.needs) };
    let need = any_of(needs);
    let (mut by, mut name, mut at) = (None, None, 0);
    while at < LINES {
        if lines[at].added.is_some() {
            by = if lines[at].name == need.by { Some(meeting.group[from + at]) } else { by };
            name = if lines[at].name == need.name { Some(meeting.group[from + at]) } else { name };
        }
        at += 1;
    }
    assert!(by.is_none() || name.is_none() || by == name);
}

/// Of any package: the side that changed it has its way, unless it is used or its group had to be taken from one side. Then that
/// is all that side has, and it is a side with everything that is used if there is one. The person is asked if both are, or none
/// is. What is used stays, or is named as missing.
#[kani::proof]
#[kani::unwind(10)]
fn each_package_is_as_somebody_left_it() {
    let world = any_world();
    let meeting = world.meet();
    // One line of one side.
    let at = any_below(2 * LINES);
    let (mut name, mut group, mut whole, mut is_mine, mut asks, mut alone) = (0, 0, false, false, false, false);
    let mut slot = 0;
    while slot < 2 * LINES {
        if slot == at {
            name = if slot < LINES { world.mine.lines[slot].name } else { world.theirs.lines[slot - LINES].name };
            (group, whole, is_mine) = (meeting.group[slot], meeting.whole[slot], meeting.is_mine[slot]);
            (asks, alone) = (meeting.asks[slot], meeting.alone[slot]);
        }
        slot += 1;
    }
    let (mine, theirs, base) = (pin(&world.mine.lines, name), pin(&world.theirs.lines, name), pin(&world.base.lines, name));
    kani::assume(mine.is_some() || theirs.is_some());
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
#[kani::proof]
#[kani::unwind(10)]
fn one_side_alone_has_its_way() {
    let world = any_world();
    for line in &world.theirs.lines {
        kani::assume(pin(&world.base.lines, line.name) == pin(&world.theirs.lines, line.name));
        kani::assume(!world.is_used(line.name) || line.added.is_none() || pin(&world.mine.lines, line.name).is_some());
    }
    for line in &world.base.lines {
        kani::assume(pin(&world.base.lines, line.name) == pin(&world.theirs.lines, line.name));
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
