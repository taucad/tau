//! How the numbers of parts stand, and how a jumper lies between its seats. Proved in `proofs/src/library.rs`.

/// How far a number of a part can be relied on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Basis {
    /// It says from which sheet or measurement it is.
    Known,
    /// Nobody read or measured it, and it says so. A result counts these.
    Assumed,
    /// It does not say. The app's own library has none.
    Unsaid,
}

/// "Assumed" wins: a reason for a guess is no sheet.
pub fn basis(has_source: bool, is_assumed: bool) -> Basis {
    match (has_source, is_assumed) {
        (_, true) => Basis::Assumed,
        (true, false) => Basis::Known,
        (false, false) => Basis::Unsaid,
    }
}

/// Into how many straight pieces a jumper is drawn.
pub const PIECES: u32 = 12;

/// How far a jumper goes straight out of its seats before it bends over, in millimetres, by how far apart they are. A real
/// one is stiff at its ends and stands up a little however near the other end is.
pub fn stands_out(apart: f64) -> f64 {
    const LEAST: f64 = 12.0;
    const MOST: f64 = 60.0;
    if apart * 0.45 > MOST {
        MOST
    } else if apart * 0.45 > LEAST {
        apart * 0.45
    } else {
        // Also when it is no number.
        LEAST
    }
}

/// How much each of four points counts for a place on the jumper: its first seat, a point straight out of that, one straight out
/// of the other seat, and that seat. Whole parts of `PIECES` to the power of three, so that they are exact.
pub fn shares(piece: u32) -> [u32; 4] {
    let gone = if piece < PIECES { piece } else { PIECES };
    let left = PIECES - gone;
    [left * left * left, 3 * left * left * gone, 3 * left * gone * gone, gone * gone * gone]
}
