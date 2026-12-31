//! How far a joint can go, laid out in the picture as lines through the point that was taken (D627).
//!
//! Nothing here decides: `touch_travel` in [`crate::protocol::touch`] says what is drawn and how far each way, and
//! `touch_way_shows` whether it is long enough to be seen. This is the geometry around them.

use super::{GraspView, V, dot, length, minus, plus, times, turned, vector};
use crate::engine::Handle;
use crate::protocol::{TouchMark, TouchTrack, TouchWay, joint_moves, touch_travel, touch_way_shows};

/// All in the picture's points from its top left, two numbers for each. Nothing where nothing is to be drawn.
#[derive(uniffi::Record, Clone, Debug, Default, PartialEq)]
pub struct GraspWay {
    /// From one end to the other, or all the way round.
    pub track: Vec<f32>,
    /// From where the part was when it was taken to where it is.
    pub changed: Vec<f32>,
    /// Where it was then.
    pub was: Vec<f32>,
    pub stops: Vec<GraspStop>,
    /// At full strength, because the part is in a hand.
    pub is_whole: bool,
}

/// A short line across the end of a way.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct GraspStop {
    pub line: Vec<f32>,
    /// The part is there and can go no further.
    pub is_reached: bool,
}

/// How long a stop is to each side, in the picture's points, and how long once it is reached.
const STOP: (f64, f64) = (8.0, 10.0);
/// Degrees for each straight piece of what is drawn round.
const PIECE: f64 = 5.0;

/// How far the joint can go, through a point that it moves. The joint is at `position` and was at `was` when the part was
/// taken, and `point` is where the point is now.
#[uniffi::export]
pub fn grasp_way(handle: Handle, point: Vec<f64>, position: f64, was: f64, mark: TouchMark, is_selected: bool, view: GraspView) -> GraspWay {
    laid(&handle, &point, position, was, mark, is_selected, &view).unwrap_or_default()
}

fn laid(handle: &Handle, point: &[f64], position: f64, was: f64, mark: TouchMark, is_selected: bool, view: &GraspView) -> Option<GraspWay> {
    let (point, pivot, axis) = (vector(point)?, vector(&handle.pivot)?, vector(&handle.axis)?);
    if !joint_moves(handle.min, handle.max) || !handle.ratio.is_finite() || view.projection.len() != 16 {
        return None;
    }
    // A cast stops at the largest whole number. A joint that goes the other way round has its ends the other way round.
    let thousandths = |position: f64| (position * handle.ratio * 1000.0).round() as i32;
    let (one, other) = (thousandths(handle.min), thousandths(handle.max));
    let way = TouchWay { turns: handle.turns, low: one.min(other), high: one.max(other), now: thousandths(position), was: thousandths(was) };
    let travel = touch_travel(mark, is_selected, way);
    if travel.track == TouchTrack::None {
        return None;
    }
    // Where the point is after so many degrees or millimetres from here, as it is seen. None behind the eye.
    let seen = |gone: f64| {
        let at = if handle.turns { plus(pivot, turned(minus(point, pivot), axis, gone.to_radians())) } else { plus(point, times(axis, gone)) };
        view.seen(at)
    };
    let line = |from: f64, to: f64| {
        let pieces = if handle.turns { ((to - from).abs() / PIECE).ceil().clamp(1.0, 72.0) } else { 1.0 };
        (0..=pieces as u32).map(|piece| seen(from + (to - from) * f64::from(piece) / pieces)).collect::<Option<Vec<_>>>()
    };
    let (back, on, was) = (-f64::from(travel.back) / 1000.0, f64::from(travel.on) / 1000.0, travel.was as f64 / 1000.0);
    let track = line(back, on)?;
    let long: f64 = track.windows(2).map(|pair| apart(pair[0], pair[1])).sum();
    if !touch_way_shows((long * 10.0) as u32) {
        return None;
    }
    let ends = [(track[0], track[1], travel.is_at_low), (track[track.len() - 1], track[track.len() - 2], travel.is_at_high)];
    let stops = if travel.track == TouchTrack::Circle { Vec::new() } else { ends.map(|(end, next, is_reached)| stop(end, next, is_reached)).into() };
    let has_changed = mark == TouchMark::Held;
    Some(GraspWay {
        changed: if has_changed && was != 0.0 { flat(&line(was, 0.0)?) } else { Vec::new() },
        was: if has_changed { flat(&[seen(was)?]) } else { Vec::new() },
        track: flat(&track),
        stops,
        is_whole: travel.is_whole,
    })
}

impl GraspView {
    /// Where a point of the model is in the picture. None behind the eye.
    fn seen(&self, at: V) -> Option<[f64; 2]> {
        let row = |row: usize| {
            let part = |column: usize| f64::from(self.projection[column * 4 + row]);
            dot([part(0), part(1), part(2)], at) + part(3)
        };
        let depth = row(3);
        let place = [(row(0) / depth + 1.0) / 2.0 * self.width, (1.0 - row(1) / depth) / 2.0 * self.height];
        (depth > 0.0 && place.iter().all(|part| part.is_finite())).then_some(place)
    }
}

/// Across the line at its end.
fn stop(end: [f64; 2], next: [f64; 2], is_reached: bool) -> GraspStop {
    let far = apart(end, next).max(1e-6);
    let side = if is_reached { STOP.1 } else { STOP.0 };
    let across = [(next[1] - end[1]) / far * side, (end[0] - next[0]) / far * side];
    GraspStop { line: flat(&[[end[0] - across[0], end[1] - across[1]], [end[0] + across[0], end[1] + across[1]]]), is_reached }
}

fn apart(a: [f64; 2], b: [f64; 2]) -> f64 {
    length([a[0] - b[0], a[1] - b[1], 0.0])
}

fn flat(points: &[[f64; 2]]) -> Vec<f32> {
    points.iter().flatten().map(|part| *part as f32).collect()
}
