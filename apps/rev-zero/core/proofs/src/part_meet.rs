use crate::protocol::{PartHash, PartMet, PartPin, part_met};

/// A package at any pin, or none.
pub(crate) fn any_line() -> Option<PartPin> {
    if kani::any() { Some(PartPin(PartHash(kani::any()))) } else { None }
}

/// Which device asks makes no difference, and what comes out is what one of the two has. For all pins.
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

/// No change is lost without a word: whoever changed a package alone has it their way, and the person is asked exactly when
/// both changed it, each in another way.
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
