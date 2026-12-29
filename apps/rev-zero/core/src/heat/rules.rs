//! What decides whether an answer is given, proved for every number (`core/proofs/src/heat.rs`).

/// How often the second guess is needed on top of the first, so that together they give off at least what is missing at
/// this node and at those before it. `share` is what is missing here over what the second guess `gives`. A number that is
/// none never passes for a small one.
pub fn lacks(before: f64, share: f64, gives: f64) -> f64 {
    if gives > 0.0 && before <= f64::INFINITY && share <= f64::INFINITY { if share > before { share } else { before } } else { f64::INFINITY }
}

/// Whether surfaces that radiate have come to rest, when the last round `moved` some place by this and the one `before`
/// it by that. `close` is what nobody minds. After ten rounds `near` will do, once rounding is all that moves.
pub fn has_settled(moved: f64, before: f64, close: f64, near: f64, round: u32) -> bool {
    moved <= close || (round > 10 && moved <= near && moved >= before)
}
