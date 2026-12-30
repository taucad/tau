use crate::protocol::*;

fn any_wholeness() -> Wholeness {
    wholeness(kani::any(), kani::any())
}

fn rank(wholeness: Wholeness) -> u8 {
    match wholeness {
        Wholeness::Fails => 0,
        Wholeness::Nothing => 1,
        Wholeness::Solid => 2,
    }
}

/// What lands leaves every thing at least as whole as it was, and what does not land for its sake would not have.
#[kani::proof]
fn a_change_lands_exactly_when_nothing_is_the_worse_for_it() {
    let (before, after) = (any_wholeness(), any_wholeness());
    assert!((change_fate(Some(before), after) == ChangeFate::Lands) == (rank(after) >= rank(before)));
    assert!(change_fate(Some(before), after) != ChangeFate::Untested);
}

/// A thing nobody has looked at without the change is never lost: such a change lands only when the thing is solid with it.
#[kani::proof]
fn what_was_not_looked_at_is_not_risked() {
    let after = any_wholeness();
    let fate = change_fate(None, after);
    assert!(fate != ChangeFate::Worse);
    assert!((fate == ChangeFate::Lands) == (after == Wholeness::Solid));
}

/// By induction for runs of every length: a scene of any three things in which each builds still does after any change that an
/// agent proposes, whether it landed or not. So no row of an agent's changes leads to a model that does not build.
#[kani::proof]
fn no_agent_makes_a_model_that_does_not_build() {
    let before: [Wholeness; 3] = [any_wholeness(), any_wholeness(), any_wholeness()];
    let after: [Wholeness; 3] = [any_wholeness(), any_wholeness(), any_wholeness()];
    let looked: bool = kani::any();
    let mut lands = true;
    for thing in 0..3 {
        lands &= change_fate(looked.then_some(before[thing]), after[thing]) == ChangeFate::Lands;
    }
    let now = if lands { after } else { before };
    for thing in 0..3 {
        assert!(before[thing] == Wholeness::Fails || now[thing] != Wholeness::Fails);
        assert!(before[thing] != Wholeness::Solid || now[thing] == Wholeness::Solid);
    }
}

/// Mending is never in the way: whatever makes a broken thing no worse can land, also one step at a time.
#[kani::proof]
fn a_broken_model_can_always_be_worked_on() {
    assert!(change_fate(Some(Wholeness::Fails), any_wholeness()) == ChangeFate::Lands);
}
