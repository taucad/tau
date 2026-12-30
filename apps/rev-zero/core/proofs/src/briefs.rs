//! An agent is told of everyone it has to do with, and of nobody else.

use crate::protocol::*;

/// Whoever someone it is told of can start, it is told of too. For any roles that can start any others, in any order and
/// also in circles.
#[kani::proof]
#[kani::unwind(6)]
fn nobody_is_left_out() {
    let starts: [u8; 4] = kani::any();
    kani::assume(starts.iter().all(|starts| *starts < 16));
    let role: u8 = kani::any_where(|role| *role < 4);
    let told = told_of(&starts, role);
    assert!(told & 1 == 1 && told >> role & 1 == 1 && told < 16);
    let place: usize = kani::any_where(|place| *place < 4);
    assert!(told >> place & 1 == 0 || starts[place] & !told == 0);
}

/// Any set that holds the coordinator and itself, and with each role all that it can start, holds everyone it is told of.
/// So it is told of nobody without need.
#[kani::proof]
#[kani::unwind(6)]
fn nobody_is_told_of_without_need() {
    let starts: [u8; 4] = kani::any();
    let role: u8 = kani::any_where(|role| *role < 4);
    let enough: u8 = kani::any();
    kani::assume(enough & 1 == 1 && enough >> role & 1 == 1);
    for place in 0..4 {
        kani::assume(enough >> place & 1 == 0 || starts[place] & !enough == 0);
    }
    assert!(told_of(&starts, role) & !enough == 0);
}

/// Only one that may change the model is told to do the work, and one that hands it on is never told so.
#[kani::proof]
fn the_work_is_given_to_one_that_may_do_it() {
    let (leads, changes): (bool, bool) = kani::any();
    assert!((duty(leads, changes) == Duty::Works) == (changes && !leads));
    assert!((duty(leads, changes) == Duty::Leads) == leads);
}
