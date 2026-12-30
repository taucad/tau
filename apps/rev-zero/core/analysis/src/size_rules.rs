//! Where to look next for a size. `core/proofs/src/size_proofs.rs` proves it.

/// A guess, kept between the largest size that is known to be too small and the smallest that is known to do, or the
/// ends of the slider. One that is no number, or no nearer than the ends, becomes their middle.
pub fn between(guess: f64, low: f64, high: f64) -> f64 {
    if guess > low && guess < high { guess } else { low + (high - low) / 2.0 }
}
