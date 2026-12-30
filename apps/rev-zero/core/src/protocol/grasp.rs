//! Where a joint goes while a hand pulls the part that it moves.

/// The joint after a step, never past where it ends. A step is at most an eighth of the way, so that a part does not jump
/// where a small move of the finger could mean a large one of the joint. One that is no number moves nothing.
pub fn joint_moved(position: f64, step: f64, min: f64, max: f64) -> f64 {
    let most = (max - min) / 8.0;
    if step.is_finite() { joint_within(position + step.clamp(-most, most), min, max) } else { position }
}

/// A place that the joint can have, the nearest to this one.
pub fn joint_within(place: f64, min: f64, max: f64) -> f64 {
    if place.is_nan() { min } else { place.clamp(min, max) }
}

/// Whether a hand can move a joint at all. One without any way to go would only shake.
pub fn joint_moves(min: f64, max: f64) -> bool {
    min.is_finite() && max.is_finite() && min < max && (max - min).is_finite()
}

/// Whether it can go no further on one side.
pub fn joint_at_limit(position: f64, min: f64, max: f64) -> bool {
    position <= min || position >= max
}
