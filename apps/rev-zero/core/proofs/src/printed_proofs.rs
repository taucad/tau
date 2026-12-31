//! A part on the printer grows to its top, and never past the height at which it comes off the bed without stopping there. What it is
//! made of is there from the height at which it begins, as every part of a model that begins later is.

use crate::laws::rules::is_here;
use crate::printed::{is_laid, next_height};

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

/// So `laid_means` of `specs/physics` speaks of a print too, with its height for the time.
#[kani::proof]
fn a_cube_is_there_as_a_part_that_begins_is() {
    let (begins, height): (u8, u8) = kani::any();
    assert!(is_laid(u32::from(begins), u32::from(height)) == is_here(Some(i32::from(begins)), None, i32::from(height)));
}
