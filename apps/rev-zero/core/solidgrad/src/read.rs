//! Reads the numbers of a step from JSON.

use std::cell::Cell;

use serde_json::Value;
use solidgrad_kernel::{Ellipse, Frame, Point2, Side, Var};

use crate::{Made, Placed};

thread_local! {
    /// How many rates the steps on this thread carry.
    static CARRIED: Cell<usize> = const { Cell::new(0) };
}

pub fn carry(rates: usize) {
    CARRIED.set(rates);
}

/// A length, or how far something is from the origin. All of them together grow with the size of the model, each rate by all
/// of the length. Directions, angles and shares do not, so those are plain numbers.
pub fn length(of: f64) -> Var {
    Var { v: of, d: vec![of; CARRIED.get()], ..Var::default() }
}

pub fn lengths<const N: usize>(from: [f64; N]) -> [Var; N] {
    from.map(length)
}

pub fn missing(what: &str) -> String {
    format!("The step has no “{what}”")
}

pub fn number(from: &Value, name: &str) -> Made<f64> {
    from[name].as_f64().filter(|it| it.is_finite()).ok_or_else(|| missing(name))
}

pub fn list<'a>(from: &'a Value, name: &str) -> Made<&'a Vec<Value>> {
    from[name].as_array().ok_or_else(|| missing(name))
}

pub fn numbers<const N: usize>(from: &Value) -> Made<[f64; N]> {
    let all: Option<Vec<f64>> = from.as_array().and_then(|all| all.iter().map(Value::as_f64).collect());
    all.and_then(|all| <[f64; N]>::try_from(all).ok())
        .filter(|all| all.iter().all(|it| it.is_finite()))
        .ok_or_else(|| "A place needs whole numbers or decimals".to_owned())
}

pub fn vector(from: &Value, name: &str) -> Made<[f64; 3]> {
    numbers(&from[name])
}

pub fn vars<const N: usize>(from: [f64; N]) -> [Var; N] {
    from.map(Var::from)
}

pub fn indices(from: &Value, name: &str) -> Made<Vec<usize>> {
    list(from, name)?.iter().map(|it| it.as_u64().map(|it| it as usize).ok_or_else(|| missing(name))).collect()
}

/// A plane to draw on: `o` is its origin, `x` and `y` are its axes.
pub struct Sheet {
    pub origin: [f64; 3],
    pub x: [f64; 3],
    pub y: [f64; 3],
    pub z: [f64; 3],
}

impl Sheet {
    pub fn read(from: &Value) -> Made<Self> {
        let (origin, x, y) = (vector(from, "o")?, vector(from, "x")?, vector(from, "y")?);
        Ok(Self { origin, x, y, z: cross(x, y) })
    }

    /// From the ground to here.
    pub fn placed(&self) -> Placed {
        std::array::from_fn(|row| [self.x[row], self.y[row], self.z[row], self.origin[row]])
    }

    pub fn frame(&self) -> Frame {
        Frame { origin: lengths(self.origin), x: vars(self.x), y: vars(self.y) }
    }
}

pub fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

pub fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

fn point(from: &Value) -> Made<Point2> {
    numbers::<2>(from).map(lengths)
}

/// One side of an outline. `s` is where it starts, and the next one's start is where it ends. `c` is the centre of an arc,
/// `r` the half axes of an ellipse around it, `p` the inner points of a Bézier curve and `t` the points of a smooth curve.
fn side(from: &Value) -> Made<Side> {
    let start = point(&from["s"])?;
    let against_clock = from["ccw"].as_bool().unwrap_or(true);
    if from["r"].is_array() {
        let around = Ellipse {
            center: point(&from["c"])?,
            radii: lengths(numbers::<2>(&from["r"])?),
            turn: Var::from(from["a"].as_f64().unwrap_or(0.0)),
        };
        let end = point(&from["e"])?;
        return if (start[0].v - end[0].v).hypot(start[1].v - end[1].v) < 1e-9 {
            around.whole().map_err(|error| error.to_string())
        } else {
            around.between(&start, &end, against_clock).map_err(|error| error.to_string())
        };
    }
    if from["c"].is_array() {
        return Ok(Side::arc(start, point(&from["c"])?, against_clock));
    }
    if let Some(points) = from["p"].as_array() {
        return Ok(Side::bezier(start, points.iter().map(point).collect::<Made<_>>()?));
    }
    if let Some(points) = from["t"].as_array() {
        let points: Vec<Point2> = points.iter().map(point).collect::<Made<_>>()?;
        return Side::through(&points, [None, None]).map_err(|error| error.to_string());
    }
    Ok(Side::line(start))
}

pub fn ring(from: &Value) -> Made<Vec<Side>> {
    from.as_array().ok_or_else(|| missing("ring"))?.iter().map(side).collect()
}

/// The outline first, and the holes in it after that.
pub fn rings(from: &Value) -> Made<Vec<Vec<Side>>> {
    list(from, "rings")?.iter().map(ring).collect()
}
