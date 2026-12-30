//! A part on the printer grows to its top, and never past the height at which it comes off the bed without stopping there.

use crate::printed::next_height;

#[kani::proof]
fn it_always_grows_and_stops_at_its_top() {
    let (now, at_once, lets_go, top): (u32, u32, u32, u32) = kani::any();
    kani::assume(at_once > 0 && now < top);
    let next = next_height(now, at_once, lets_go, top);
    assert!(next > now && next <= top);
    assert!(next - now <= at_once);
}

#[kani::proof]
fn it_never_passes_the_height_at_which_it_lets_go() {
    let (now, at_once, lets_go, top): (u32, u32, u32, u32) = kani::any();
    kani::assume(at_once > 0 && now < lets_go);
    assert!(next_height(now, at_once, lets_go, top) <= lets_go);
}
