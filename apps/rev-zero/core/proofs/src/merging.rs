use crate::protocol::*;

/// What is shown, for contents as numbers.
fn shown(base: u8, cloud: u8, mine: u8) -> (u8, Settled) {
    let settled = settle(cloud != base, mine != base, cloud == mine);
    (if settled == Settled::Mine { mine } else { cloud }, settled)
}

/// A change is shown, or the person is asked about it. They are asked only when both sides changed it, each its own way.
#[kani::proof]
fn merging_hides_nothing() {
    let (base, cloud, mine): (u8, u8, u8) = kani::any();
    let (shown, settled) = shown(base, cloud, mine);
    assert!(mine == base || shown == mine || settled == Settled::Clash);
    assert!(cloud == base || shown == cloud);
    assert_eq!(settled == Settled::Clash, cloud != base && mine != base && cloud != mine);
    // Nothing is made up.
    assert!(shown == cloud || shown == mine);
}

/// Without a clash, two devices that merge the other's work at the same time end with the same.
#[kani::proof]
fn merging_agrees() {
    let (base, one, other): (u8, u8, u8) = kani::any();
    let (here, there) = (shown(base, one, other), shown(base, other, one));
    assert_eq!(here.1 == Settled::Clash, there.1 == Settled::Clash);
    assert!(here.1 == Settled::Clash || here.0 == there.0);
}

fn any_lines() -> OldLines {
    let span = OldLines { start: kani::any(), end: kani::any() };
    kani::assume(span.start <= span.end);
    span
}

/// Changes that do not meet can both be made, one after the other from the top: none begins inside another.
#[kani::proof]
fn changes_apart_fit_together() {
    let (one, other) = (any_lines(), any_lines());
    assert_eq!(lines_meet(one, other), lines_meet(other, one));
    let (first, second) = if one <= other { (one, other) } else { (other, one) };
    if !lines_meet(one, other) {
        assert!(first.end <= second.start);
        assert!(first != second);
    }
    kani::cover!(!lines_meet(one, other) && first.end == second.start);
    kani::cover!(lines_meet(one, other));
}
