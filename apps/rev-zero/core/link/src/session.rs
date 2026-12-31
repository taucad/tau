//! The number of a session, which never repeats: two copies of a counter in the flash of a board, each with its own check.
//!
//! A copy is the number and its opposite, every bit turned over. Flash writes noughts into ones, and erasing makes ones again.
//! So a write or an erasure that is cut leaves ones where there should be noughts and never the other way about, and a copy
//! with a one too many has a number and an opposite that do not fit. No other check of the same length is as sure of that.
//!
//! The copies lie in two sectors that are erased one at a time (`uf2::Flash::copy`). The one that is written is always the
//! older, or one that is spoilt, so the number that counts is never touched.

/// A copy as it lies in flash.
pub type Copy = [u8; 8];

/// The number of a copy, or `None` when it is spoilt or was never written.
pub fn read(copy: &Copy) -> Option<u32> {
    let number = u32::from_le_bytes([copy[0], copy[1], copy[2], copy[3]]);
    let opposite = u32::from_le_bytes([copy[4], copy[5], copy[6], copy[7]]);
    if opposite == !number { Some(number) } else { None }
}

pub fn write(number: u32) -> Copy {
    let ([a, b, c, d], [e, f, g, h]) = (number.to_le_bytes(), (!number).to_le_bytes());
    [a, b, c, d, e, f, g, h]
}

/// The greater of the copies whose check is right.
pub fn newest(copies: &[Copy; 2]) -> Option<u32> {
    match (read(&copies[0]), read(&copies[1])) {
        (Some(a), Some(b)) => Some(if a > b { a } else { b }),
        (a, None) => a,
        (None, b) => b,
    }
}

/// What to write for the next session.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Next {
    pub number: u32,
    /// Which copy's sector to erase and write, 0 or 1.
    pub place: usize,
    pub copy: Copy,
}

/// The next session's number, one above the newest. It counts only when it is in flash: the board writes `copy`, reads both
/// again, and hands the number on only when [`newest`] gives it. `None` when the numbers are used up.
pub fn next(copies: &[Copy; 2]) -> Option<Next> {
    let number = match newest(copies) {
        Some(number) => number.checked_add(1)?,
        None => 1,
    };
    let place = match (read(&copies[0]), read(&copies[1])) {
        (Some(a), Some(b)) => (a > b) as usize,
        (Some(_), None) => 1,
        _ => 0,
    };
    Some(Next { number, place, copy: write(number) })
}
