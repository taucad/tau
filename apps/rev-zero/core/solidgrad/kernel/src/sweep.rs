//! A disc swept along a helix.

use crate::curve::{settle, Curve};
use crate::error::{Error, Result};
use crate::primitive::{cylinder, face, record, CURVE_TOL};
use crate::scalar::{Real, Var};
use crate::solid::{Coedge, Edge, Kink, Solid};
use crate::surface::{Kind, Span, Surface, IDENTITY};
use crate::vec3::{along, cross, dot, Bounds, V3};
use std::f64::consts::TAU;
use std::sync::Arc;

/// Distance within which every point has one nearest point on a stretch of a
/// helix that turns by `length`.
fn reach(radius: f64, climb: f64, length: f64) -> f64 {
    let (r2, c2) = (radius * radius, climb * climb);
    let bend = (r2 + c2) / radius;
    let gap = |u: f64| (2.0 * r2 * (1.0 - u.cos()) + c2 * u * u).sqrt();
    // The distance between two points grows until its slope vanishes, and is
    // least again within the turn after that.
    let slope = |u: f64| r2 * u.sin() + c2 * u;
    let steps = 400;
    let at = |k: usize| TAU * k as f64 / steps as f64;
    let Some(k) = (1..steps).find(|&k| slope(at(k)) < 0.0) else {
        return bend;
    };
    if length <= at(k) {
        return bend;
    }
    // From here to a full turn, first falling and then rising.
    let (mut a, mut b) = (at(k), TAU.min(length));
    if slope(b) > 0.0 {
        for _ in 0..60 {
            let m = 0.5 * (a + b);
            if slope(m) < 0.0 {
                a = m;
            } else {
                b = m;
            }
        }
    }
    bend.min(0.5 * gap(b))
}

/// Sweep a disc of radius `tube`, square to its path, along a helix around the
/// z axis. The path starts on the x axis at `radius` and climbs to `height`
/// while it makes `turns`, clockwise if they are negative.
pub fn helix(feature: &str, tube: Var, radius: Var, height: Var, turns: Var) -> Result<Solid> {
    let all = [&tube, &radius, &height, &turns];
    if all.iter().any(|x| !x.v.is_finite()) || !(tube.v > 0.0 && radius.v > 0.0) {
        return Err(Error::InvalidInput("a helix needs positive radii"));
    }
    let zero = || Var::from(0.0);
    let one = || Var::from(1.0);
    if turns.v == 0.0 {
        // A straight bar. Which way it starts to bend depends on the sign.
        let down = height.v < 0.0;
        let foot = if down { height.clone() } else { zero() };
        let mut out = cylinder(feature, tube, if down { -height } else { height })?;
        out = out.moved([0.0, 0.0, 1.0], zero(), [radius, zero(), foot]);
        let bends = turns.d.iter().enumerate().filter(|(_, d)| **d != 0.0);
        let names = [0, 1].map(|s| out.surfaces[s].name.clone());
        out.kinks.extend(bends.map(|(parameter, _)| Kink {
            parameter,
            volume: true,
            between: names.clone(),
        }));
        return Ok(out);
    }
    let end = turns * Var::from(TAU);
    let climb = height.clone() / end.clone();
    let long = (radius.clone() * radius.clone() + climb.clone() * climb.clone()).sqrt();
    let (lo, hi) = (end.v.min(0.0), end.v.max(0.0));
    // Room to spare past the ends, as far as the turns leave it.
    let mut spare = tube.v / long.v;
    let span = loop {
        let reach = reach(radius.v, climb.v, hi - lo + 2.0 * spare);
        if tube.v < 0.999 * reach {
            break Span {
                lo: lo - spare,
                hi: hi + spare,
                reach,
            };
        }
        spare *= 0.5;
        if spare * long.v < 0.02 * tube.v {
            return Err(Error::InvalidInput(
                "the turns of a helix run into each other",
            ));
        }
    };
    let axis =
        |k: usize| -> V3<Var> { std::array::from_fn(|i| if i == k { one() } else { zero() }) };
    let side = Surface {
        kind: Kind::Helix,
        origin: axis(3),
        x: axis(0),
        y: axis(1),
        z: axis(2),
        a: radius.clone(),
        b: tube.clone(),
        c: climb.clone(),
        span: Some(span),
        cut: 0.0,
        home: span.lo,
        tilt: IDENTITY,
        net: None,
    };
    let cap = |u: Var, way: f64| {
        let (s, c) = u.clone().sin_cos();
        let origin = [
            radius.clone() * c.clone(),
            radius.clone() * s.clone(),
            climb.clone() * u,
        ];
        let share = |x: Var| x * Var::from(way) / long.clone();
        let z = [
            share(-(radius.clone() * s.clone())),
            share(radius.clone() * c.clone()),
            share(climb.clone()),
        ];
        let x = [c, s, zero()];
        Surface {
            kind: Kind::Plane,
            origin,
            y: cross(&z, &x),
            x,
            z,
            a: zero(),
            b: zero(),
            c: zero(),
            span: None,
            cut: 0.0,
            home: 0.0,
            tilt: IDENTITY,
            net: None,
        }
    };
    let ahead = end.v.signum();
    let far = radius.v + tube.v;
    let mut bounds = Bounds::empty();
    let drop = tube.v * radius.v / long.v;
    bounds.include(&[-far, -far, height.v.min(0.0) - drop], 0.0);
    bounds.include(&[far, far, height.v.max(0.0) + drop], 0.0);
    let mut out = Solid {
        surfaces: vec![
            record(feature, "side", side),
            record(feature, "start", cap(zero(), -ahead)),
            record(feature, "end", cap(end, ahead)),
        ],
        vertices: vec![],
        edges: vec![],
        faces: vec![],
        bounds,
        kinks: vec![],
        history: None,
        fit: crate::fit::now(),
        near_misses: crate::fit::missed(),
    };
    let size = bounds.diagonal();
    let mut around = Vec::new();
    let mut ends = Vec::new();
    for i in 0..2 {
        let (a, b) = (&out.surfaces[0].shape, &out.surfaces[i + 1].shape);
        let guess = along(&b.origin, tube.v, &b.x);
        let seed = settle(a, b, guess, &guess, &b.y)
            .ok_or(Error::Inconsistent("a rim did not converge"))?;
        let mut room = Bounds::empty();
        room.include(&b.origin, 1.5 * tube.v);
        let curve = Curve::trace(a, b, seed, &room, CURVE_TOL * size)?;
        if !curve.closed {
            return Err(Error::Inconsistent("a rim did not close"));
        }
        // The disc is on the left when seen from outside.
        let start = &curve.nodes[0];
        let forward = dot(&cross(&b.z, &start.tangent), &b.x) < 0.0;
        around.push(vec![Coedge {
            edge: i,
            forward: !forward,
        }]);
        ends.push(vec![vec![Coedge { edge: i, forward }]]);
        out.edges.push(Edge {
            on: [0, i + 1],
            between: [0, i + 1],
            range: (0.0, curve.length()),
            curve: Arc::new(curve),
            ends: None,
        });
    }
    out.faces.push(face(0, around, bounds));
    for (i, rim) in ends.into_iter().enumerate() {
        let b = out.edge_bounds(&rim);
        out.faces.push(face(i + 1, rim, b));
    }
    out.clear_poles()?;
    out.check()?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vec3::{dist, sub, unit, P};

    /// The direction a helix takes from its start.
    fn heading(s: &Surface, u: f64) -> P {
        let h = 1e-6;
        let at = |u: f64| s.point(u, 0.0);
        unit(&sub(&at(u + h), &at(u - h)))
    }

    #[test]
    fn projects_onto_the_nearest_turn() {
        let s = helix("h", 1.0.into(), 6.0.into(), 20.0.into(), 4.0.into()).unwrap();
        let s = &s.surfaces[0].shape;
        for k in 0..400 {
            let f = k as f64;
            let q = [9.0 * (1.7 * f).sin(), 9.0 * (2.3 * f).cos(), 0.06 * f - 2.0];
            let found = s.project(&q);
            let (lo, hi) = s.u_ends();
            let path = |u: f64| [6.0 * u.cos(), 6.0 * u.sin(), s.c * u];
            let steps = 20_000;
            let near = (0..=steps)
                .map(|i| dist(&q, &path(lo + (hi - lo) * i as f64 / steps as f64)))
                .fold(f64::INFINITY, f64::min);
            assert!((found.distance + 1.0 - near).abs() < 1e-4);
            if found.u > lo && found.u < hi {
                let foot = along(&q, -found.distance, &found.normal);
                assert!(dist(&foot, &s.point(found.u, found.v)) < 1e-9);
                assert!(dot(&found.normal, &heading(s, found.u)).abs() < 0.3);
            }
        }
    }
}
