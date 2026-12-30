//! What is decided while a part gets lighter. Proved in `core/proofs/src/lighter_proofs.rs`.

/// How far a share may move in one round.
pub const MOVE: f64 = 0.2;

/// How much of a cube stays after a round: near what would be best, but no further than one move from what it was, and
/// always from 0 to 1. A cube that has to stay is full.
pub fn next_share(now: f64, best: f64, keeps: bool) -> f64 {
    if keeps {
        return 1.0;
    }
    let (low, high) = ((now - MOVE).max(0.0), (now + MOVE).min(1.0));
    // A best that is no number moves nothing.
    if best >= high {
        high
    } else if best <= low {
        low
    } else if best > low {
        best
    } else {
        now
    }
}

/// Whether the search is over after so many rounds. It goes on while the charge still rises, but never beyond `most`.
pub fn is_over(round: u32, most: u32, is_full_charge: bool, is_settled: bool) -> bool {
    round >= most || (is_full_charge && is_settled)
}

/// By how many times a bar gets thicker in a round: near what would be best, but from a fifth less to a fifth more.
pub fn growth(best: f64) -> f64 {
    if best >= 1.2 {
        1.2
    } else if best > 0.8 {
        best
    } else {
        0.8
    }
}

/// How finely a model of bars is drawn: fine enough for the thinnest bar, and no finer than 160 steps along the part.
pub fn drawn_in(thinnest: f64, longest: f64) -> f64 {
    let least = longest / 160.0;
    if thinnest * 0.6 > least { thinnest * 0.6 } else { least }
}
