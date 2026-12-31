//! A hand on a part that a joint moves: where the joint has to go to keep the point that was taken hold of under the finger.
//!
//! Nothing here decides: `protocol/grasp.rs` says how far it goes at once and where it ends. This is the geometry around it.

mod way;

use crate::engine::Handle;
use crate::protocol::{joint_at_limit, joint_moved, joint_moves, joint_within};

pub use way::*;

type V = [f64; 3];

/// The picture that the finger moves over.
#[derive(uniffi::Record, Clone, Debug)]
pub struct GraspView {
    /// From the model to the picture, column by column.
    pub projection: Vec<f32>,
    /// In the view's points.
    pub width: f64,
    pub height: f64,
    /// Points for each millimetre at the camera's target.
    pub scale: f64,
}

/// Where a joint is under a hand.
#[derive(uniffi::Record, Clone, Copy, Debug, PartialEq)]
pub struct GraspPlace {
    pub position: f64,
    /// The same in steps that a person would choose: whole degrees, or a five-hundredth of the way in round numbers.
    pub chosen: f64,
    pub is_at_limit: bool,
}

/// The joint as it is taken hold of, or `None` when no hand can move it.
#[uniffi::export]
pub fn grasp_taken(handle: Handle) -> Option<GraspPlace> {
    let has_axis = vector(&handle.pivot).is_some() && vector(&handle.axis).is_some();
    (has_axis && joint_moves(handle.min, handle.max)).then(|| placed(&handle, joint_within(handle.position, handle.min, handle.max)))
}

/// Follow the finger, from where the joint is now. `point` was taken hold of when the joint was at the handle's own position.
///
/// A few steps of damped least squares: they hold still where the part can only move towards the eye, where the finger says
/// nothing.
#[uniffi::export]
pub fn grasp_followed(handle: Handle, point: Vec<f64>, position: f64, across: f64, down: f64, view: GraspView) -> GraspPlace {
    if !joint_moves(handle.min, handle.max) {
        return GraspPlace { position, chosen: position, is_at_limit: true };
    }
    let mut now = joint_within(position, handle.min, handle.max);
    let (Some(point), Some(pivot), Some(axis)) = (vector(&point), vector(&handle.pivot), vector(&handle.axis)) else { return placed(&handle, now) };
    if view.projection.len() != 16 {
        return placed(&handle, now);
    }
    let arm = minus(point, pivot);
    let seen = |position: f64| {
        let place = carried(&handle, point, pivot, axis, position);
        let row = |row: usize| {
            let part = |column: usize| f64::from(view.projection[column * 4 + row]);
            part(0) * place[0] + part(1) * place[1] + part(2) * place[2] + part(3)
        };
        let depth = row(3);
        [(row(0) / depth + 1.0) / 2.0 * view.width, (1.0 - row(1) / depth) / 2.0 * view.height]
    };
    let little = (handle.max - handle.min) * 0.001;
    // How far the point moves for each step, in millimetres, and the finger's points for each of those.
    let reach = if handle.turns { length(minus(arm, times(axis, dot(arm, axis)))).max(3.0).to_radians() } else { 1.0 };
    let most = reach * handle.ratio.abs() * view.scale;
    let damping = most * most * 0.02;
    for _ in 0..8 {
        let (after, before, here) = (seen(now + little), seen(now - little), seen(now));
        let slope = [(after[0] - before[0]) / (2.0 * little), (after[1] - before[1]) / (2.0 * little)];
        let step = ((across - here[0]) * slope[0] + (down - here[1]) * slope[1]) / (slope[0] * slope[0] + slope[1] * slope[1] + damping);
        now = joint_moved(now, step, handle.min, handle.max);
    }
    placed(&handle, now)
}

/// Where the point that was taken hold of is with the joint at this position.
#[uniffi::export]
pub fn grasp_point(handle: Handle, point: Vec<f64>, position: f64) -> Vec<f64> {
    let (Some(at), Some(pivot), Some(axis)) = (vector(&point), vector(&handle.pivot), vector(&handle.axis)) else { return point };
    carried(&handle, at, pivot, axis, position).to_vec()
}

/// The value of the joint for the eye, with its unit where the parameter has the joint's own.
#[uniffi::export]
pub fn grasp_words(handle: Handle, place: GraspPlace) -> String {
    let number = crate::names::written_number(place.chosen);
    match (handle.turns, (0.99..=1.01).contains(&handle.ratio.abs())) {
        (true, true) => format!("{number}°"),
        (false, true) => format!("{number} mm"),
        _ => number,
    }
}

/// A point that the joint moves, from where it is at the handle's own position.
fn carried(handle: &Handle, point: V, pivot: V, axis: V, position: f64) -> V {
    let moved = (position - handle.position) * handle.ratio;
    if handle.turns { plus(pivot, turned(minus(point, pivot), axis, moved.to_radians())) } else { plus(point, times(axis, moved)) }
}

fn placed(handle: &Handle, position: f64) -> GraspPlace {
    let step = if handle.turns && handle.ratio.abs() >= 0.99 { 1.0 } else { 10f64.powf(((handle.max - handle.min) / 500.0).log10().ceil()) };
    GraspPlace {
        position,
        chosen: joint_within((position / step).round() * step, handle.min, handle.max),
        is_at_limit: joint_at_limit(position, handle.min, handle.max),
    }
}

fn vector(of: &[f64]) -> Option<V> {
    of.try_into().ok()
}

fn plus(a: V, b: V) -> V {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

fn minus(a: V, b: V) -> V {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn times(a: V, by: f64) -> V {
    a.map(|part| part * by)
}

fn dot(a: V, b: V) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn length(a: V) -> f64 {
    dot(a, a).sqrt()
}

/// Around an axis of length one, by Rodrigues' formula.
fn turned(arm: V, axis: V, angle: f64) -> V {
    let (sin, cos) = angle.sin_cos();
    let across = [axis[1] * arm[2] - axis[2] * arm[1], axis[2] * arm[0] - axis[0] * arm[2], axis[0] * arm[1] - axis[1] * arm[0]];
    plus(plus(times(arm, cos), times(across, sin)), times(axis, dot(axis, arm) * (1.0 - cos)))
}
