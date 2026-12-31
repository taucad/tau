//! How the numbers of parts stand, and how a jumper lies between its seats (`protocol/library.rs`).
use crate::protocol::library::*;

/// A number is known only when it has a source and nobody says that it is a guess, and a guess is never passed over.
#[kani::proof]
fn a_guess_is_never_a_known_number() {
    let (has_source, is_assumed): (bool, bool) = (kani::any(), kani::any());
    let stands = basis(has_source, is_assumed);
    assert!((stands == Basis::Known) == (has_source && !is_assumed));
    assert!((stands == Basis::Assumed) == is_assumed);
    assert!((stands == Basis::Unsaid) == (!has_source && !is_assumed));
}

/// A jumper stands out of its seats by a length that can be drawn, whatever it is asked for, also for no number.
#[kani::proof]
fn a_jumper_stands_out_a_little() {
    let out = stands_out(kani::any());
    assert!((12.0..=60.0).contains(&out));
}

/// Every place on a jumper lies between its four points: no share is below nought and together they are one whole. It
/// begins in the one seat and ends in the other, and in between it leaves both. For any piece that is asked for.
#[kani::proof]
fn a_jumper_goes_from_seat_to_seat() {
    let piece: u32 = kani::any();
    let [first, out, back, last] = shares(piece);
    let whole = PIECES * PIECES * PIECES;
    assert!(first + out + back + last == whole);
    assert!((first == whole) == (piece == 0));
    assert!((last == whole) == (piece >= PIECES));
    kani::cover!(out > first && back > 0);
}
