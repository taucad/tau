//! The search for a size never leaves the slider, whatever the rates say.

use crate::size::between;

#[kani::proof]
fn a_guess_stays_between_the_ends() {
    let (guess, low, high): (f64, f64, f64) = kani::any();
    // Up to a kilometre, in millimetres.
    kani::assume(low >= -1e6 && high <= 1e6 && low < high);
    let next = between(guess, low, high);
    assert!(next >= low && next <= high);
}
