//! How a body goes that its file moves, whatever pushes on it.
//!
//! A file says where it is at some moments, and between two of them it goes straight on. Then its speed jumps at each of
//! those moments, and nothing that lies on it could follow. So each corner is rounded for a short while before and after it,
//! at one steady acceleration. It never goes beyond what the file says, and where the file keeps still it is still.
//!
//! Nothing here decides: what a corner is and that it joins its two lines is in `laws/corner.rs`, which is proved, and that a
//! course is followed whatever pushes is `moved_means` in `specs/physics/Meaning.lean`.

use std::f64::consts::TAU;

use super::pose::{Vector, dot, length, times};
use super::Pose;
use crate::laws::corner::{Corner, around};
use crate::laws::{Curve, Knot};

/// A body is asked for this often while it moves, in seconds, so that no turn between two of its keys is missed.
pub const OFTEN: f64 = 1.0 / 24.0;
/// The longest that a corner is rounded for, in seconds. The eye sees no difference to the file.
const ROUNDED: f64 = 1.0 / 24.0;

/// Where a body is over time, seen from where it is at the start: how far along each of the three axes, in metres, and how
/// far round them, in radians. A turn is one about one axis, and its three numbers are that axis, as long as the angle.
#[derive(Clone, PartialEq)]
pub struct Course(pub [Curve; 6]);

impl std::fmt::Debug for Course {
    /// Its curves are far too long to look at.
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        out.write_str("Course")
    }
}

impl Course {
    /// Through these places at these moments, counted in seconds from the start. One that `repeats` begins with the first of
    /// them, and again after the last.
    pub fn through(places: &[(f64, Pose)], repeats: bool) -> Option<Self> {
        let (first, last) = (places.first()?, places.last()?);
        let mut before = [0.0; 3];
        let mut ways: Vec<(f64, [f64; 6])> = Vec::with_capacity(places.len());
        for (time, place) in places {
            before = about(place, before);
            let ([x, y, z], [a, b, c]) = (place.at, before);
            ways.push((if repeats { time - first.0 } else { *time }, [x, y, z, a, b, c]));
        }
        let every = last.0 - first.0;
        let keys: [_; 6] = std::array::from_fn(|way| straight(ways.iter().map(|(time, at)| (*time, at[way]))));
        // No corner begins before the start, so all of it is that much later.
        let late = keys.iter().map(|keys| early(keys)).fold(0.0, f64::max);
        let curve = |way: usize| if repeats { round(&keys[way], every) } else { once(&keys[way], late) };
        (every > 0.0).then(|| Self(std::array::from_fn(curve)))
    }

    /// Seen from where it is at the start.
    pub fn at(&self, time: f64) -> Pose {
        let [x, y, z, a, b, c] = std::array::from_fn(|way| self.0[way].at(time));
        let angle = length([a, b, c]);
        let (sin, cos) = (angle / 2.0).sin_cos();
        let [i, j, k] = if angle > 0.0 { times([a, b, c], sin / angle) } else { [0.0; 3] };
        Pose { at: [x, y, z], turn: [cos, i, j, k] }
    }
}

/// A turn as its axis, as long as its angle. The same turn has many, a whole turn apart, and this is the nearest to the one
/// before it: so what goes round and round has gone round as often.
fn about(place: &Pose, before: Vector) -> Vector {
    let [w, x, y, z] = place.turn;
    let sin = length([x, y, z]);
    if sin < 1e-9 {
        // Whole turns, about the axis from before.
        let far = length(before);
        return if far > 0.0 { times(before, (far / TAU).round() * TAU / far) } else { before };
    }
    let (axis, angle) = (times([x, y, z], 1.0 / sin), 2.0 * sin.atan2(w));
    times(axis, angle + ((dot(before, axis) - angle) / TAU).round() * TAU)
}

/// The keys at which a way does not just go on.
fn straight(keys: impl Iterator<Item = (f64, f64)>) -> Vec<(f64, f64)> {
    let mut kept: Vec<(f64, f64)> = Vec::new();
    for (time, at) in keys {
        if let [.., (t0, x0), (t1, x1)] = kept[..] {
            let on = x0 + (at - x0) * (t1 - t0) / (time - t0);
            if (on - x1).abs() <= 1e-9 {
                kept.pop();
            }
        }
        kept.push((time, at));
    }
    kept
}

fn slopes(keys: &[(f64, f64)]) -> Vec<f64> {
    keys.windows(2).map(|two| (two[1].1 - two[0].1) / (two[1].0 - two[0].0)).collect()
}

/// How long the corner between two stretches is rounded for.
fn window(before: f64, after: f64) -> f64 {
    before.min(after).min(ROUNDED)
}

/// Where a corner begins, and where the line after it goes on.
fn corner(time: f64, at: f64, [before, after]: [f64; 2], long: f64) -> [Knot; 2] {
    around(Corner { time, at, before, half: long / 2.0, bends: (after - before) / (2.0 * long) })
}

/// How long before the start the first corner would begin.
fn early(keys: &[(f64, f64)]) -> f64 {
    match keys {
        [(t0, x0), (t1, x1), ..] if x0 != x1 => window(f64::INFINITY, t1 - t0) / 2.0 - t0,
        _ => 0.0,
    }
}

/// It stands before the first key and after the last.
fn once(keys: &[(f64, f64)], late: f64) -> Curve {
    let slopes = slopes(keys);
    let lasts = |i: usize| keys.get(i + 1).map_or(f64::INFINITY, |next| next.0 - keys[i].0);
    let long = |i: usize| window(if i == 0 { f64::INFINITY } else { lasts(i - 1) }, lasts(i));
    let mut all = Vec::new();
    for (i, (time, at)) in keys.iter().enumerate() {
        let before = if i == 0 { 0.0 } else { slopes[i - 1] };
        let after = slopes.get(i).copied().unwrap_or(0.0);
        if before != after {
            all.extend(corner(time + late, *at, [before, after], long(i)));
        }
    }
    let value = keys.first().map_or(0.0, |key| key.1);
    Curve::Pieces { start: 0.0, value, slope: 0.0, knots: all }
}

/// It goes on for ever, and the last key is the first of the next round.
fn round(keys: &[(f64, f64)], every: f64) -> Curve {
    let slopes = slopes(keys);
    let (Some(first), Some(last), Some((_, start))) = (slopes.first(), slopes.last(), keys.first()) else { return Curve::NOTHING };
    let lasts = |i: usize| keys[i + 1].0 - keys[i].0;
    let ends = window(lasts(slopes.len() - 1), lasts(0));
    let climbs = keys[keys.len() - 1].1 - start;
    let turn = |time: f64, at: f64| corner(time, at, [*last, *first], ends);
    // The half of the corner at the end that a round begins with, and at last the half that it ends with.
    let mut all = turn(0.0, *start).to_vec();
    for i in 1..slopes.len() {
        all.extend(corner(keys[i].0, keys[i].1, [slopes[i - 1], slopes[i]], window(lasts(i - 1), lasts(i))));
    }
    all.push(turn(every, start + climbs)[0]);
    Curve::Again { every, climbs, of: Box::new(Curve::Pieces { start: 0.0, value: *start, slope: 0.0, knots: all }) }
}
