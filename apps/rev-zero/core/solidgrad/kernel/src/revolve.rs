//! Solids of revolution.

use crate::affine::Profile;
use crate::boolean::close_face;
use crate::curve::Curve;
use crate::error::{Error, Result};
use crate::primitive::{face, record, CURVE_TOL};
use crate::scalar::{Real, Var};
use crate::sketch::{arc_edge, check_rings, direction, Frame, Point2, Ring, Side};
use crate::solid::{Coedge, Edge, Kink, Solid, Vertex};
use crate::spline::Grid;
use crate::strand::Strand;
use crate::surface::{Kind, Placement, Surface, IDENTITY};
use crate::vec3::{cross, dot, sub, Bounds, V3};
use std::f64::consts::{FRAC_PI_2, PI, TAU};
use std::sync::Arc;

fn zero() -> Var {
    Var::from(0.0)
}

/// A surface around the z axis.
pub(crate) fn around(kind: Kind, z: Var, up: f64, a: Var, b: Var) -> Surface<Var> {
    Surface {
        kind,
        origin: [zero(), zero(), z],
        x: [1.0, 0.0, 0.0].map(Var::from),
        y: [0.0, up, 0.0].map(Var::from),
        z: [0.0, 0.0, up].map(Var::from),
        a,
        b,
        cut: 0.0,
        home: 0.0,
        tilt: IDENTITY,
        c: 0.0.into(),
        span: None,
        net: None,
    }
}

/// Whether a length stays zero, and not only happens to be zero now.
fn stays_zero(v: &Var, size: f64) -> bool {
    v.v.abs() <= 1e-12 * size && v.d.iter().all(|d| d.abs() <= 1e-12)
}

/// The surface of a freeform side, with `u` around the axis. `on_axis` tells which ends
/// are there.
fn turned_spline(side: &Strand<2>, on_axis: [bool; 2]) -> Surface<Var> {
    let line = [(0.0, 1), (1.0, 1)];
    let [_, knots] = Grid::between([1, side.degree], [&line, &side.knots], [false; 2]).knots;
    let mut poles = side.poles.clone();
    let last = poles.len() - 1;
    for (i, _) in [0, last].into_iter().zip(on_axis).filter(|x| x.1) {
        poles[i][0] = 0.0.into();
    }
    let profile = Profile {
        degree: side.degree,
        knots,
        closed: false,
        poles,
    };
    profile.spun(&|p| p)
}

/// The surfaces and circles that a profile makes around the z axis, before
/// there are any faces.
struct Turned {
    out: Solid,
    ring: Ring,
    size: f64,
    /// For each side its surface, unless it lies on the axis, whether that
    /// faces out, and a box around it.
    place: Vec<Option<usize>>,
    senses: Vec<f64>,
    boxes: Vec<Bounds>,
    /// For each corner its circle, unless it lies on the axis.
    circles: Vec<Option<usize>>,
}

/// Turn a profile around the z axis. Points are distances from the axis and
/// heights.
fn turned(feature: &str, sides: &[Side]) -> Result<Turned> {
    let mut size: f64 = 0.0;
    for v in sides.iter().flat_map(Side::numbers) {
        size = size.max(v.v.abs());
    }
    let mut ring = Ring::new(sides.to_vec(), size)?;
    if ring.area() < 0.0 {
        ring = ring.reversed(size)?;
    }
    if ring.area() < 1e-12 * size * size {
        return Err(Error::InvalidInput("a profile encloses no area"));
    }
    let ring = [ring.with_ends(size)?];
    let _fit = crate::fit::at_least(crate::fit::FINEST);
    check_rings(&ring, size)?;
    let [ring] = ring;
    // A wall with a corner at an end has it at the top of its range, so it may only have
    // one. A cut through the axis can make such corners.
    let ring = halve_walls(ring, size)?;
    let on_axis = |r: f64| r.abs() <= 1e-9 * size;
    let n = ring.sides.len();
    let mut out = Solid {
        surfaces: vec![],
        vertices: vec![],
        edges: vec![],
        faces: vec![],
        bounds: Bounds::empty(),
        kinks: vec![],
        history: None,
        fit: crate::fit::now(),
        near_misses: crate::fit::missed(),
    };
    // The surface of each side, unless the side lies on the axis.
    let mut place: Vec<Option<usize>> = Vec::new();
    let mut senses = Vec::new();
    let mut boxes = Vec::new();
    for (i, side) in ring.sides.iter().enumerate() {
        let shape = &ring.shapes[i];
        let next = &ring.sides[(i + 1) % n].start;
        let mut spots = vec![shape.a, shape.b];
        let (surface, sense) = match &side.arc {
            None if side.spline.is_some() => {
                let course = shape.spline.as_ref().expect("a freeform side has a course");
                let ends = [shape.a, shape.b].map(|p| on_axis(p[0]));
                let clear = if ends.contains(&true) {
                    course.stays_above(0)
                } else {
                    course.least(0, 1e-3 * size) > 1e-6 * size
                };
                if !clear {
                    return Err(Error::InvalidInput(
                        "a spline side can reach the axis only at its ends, and not along it",
                    ));
                }
                let [lo, hi] = shape.bounds();
                spots.extend([lo, hi]);
                (turned_spline(&side.strand(next, shape, false), ends), 1.0)
            }
            None => {
                if on_axis(shape.a[0]) && on_axis(shape.b[0]) {
                    place.push(None);
                    senses.push(1.0);
                    boxes.push(Bounds::empty());
                    continue;
                }
                let [dr, dz] = [0, 1].map(|k| next[k].clone() - side.start[k].clone());
                let up = if dz.v < 0.0 { -1.0 } else { 1.0 };
                if stays_zero(&dz, size) {
                    let up = -dr.v.signum();
                    (
                        around(Kind::Plane, side.start[1].clone(), up, zero(), zero()),
                        1.0,
                    )
                } else if stays_zero(&dr, size) {
                    let [r, z] = side.start.clone();
                    (around(Kind::Cylinder, z, 1.0, r, zero()), up)
                } else {
                    // Start from the wider end, away from a possible tip.
                    let wide = if dr.v > 0.0 { next } else { &side.start };
                    let [r, z] = wide.clone();
                    let k = || Var::from(up);
                    let angle = (dr * k()).atan2(dz * k());
                    (around(Kind::Cone, z, 1.0, r, angle), up)
                }
            }
            Some((c, ccw)) => {
                let (centre, r, _, _) = shape.arc.unwrap();
                for (k, by) in [(0, r), (0, -r), (1, r), (1, -r)] {
                    let mut p = centre;
                    p[k] += by;
                    if shape.holds(p, 0.0) {
                        spots.push(p);
                    }
                }
                let radius = {
                    let [x, y] = [0, 1].map(|k| side.start[k].clone() - c[k].clone());
                    (x.clone() * x + y.clone() * y).sqrt()
                };
                let z = c[1].clone();
                let sense = if *ccw { 1.0 } else { -1.0 };
                if stays_zero(&c[0], size) {
                    (around(Kind::Sphere, z, 1.0, radius, zero()), sense)
                } else {
                    (around(Kind::Torus, z, 1.0, c[0].clone(), radius), sense)
                }
            }
        };
        if spots.iter().any(|p| p[0] < -1e-9 * size) {
            return Err(Error::InvalidInput("a profile crosses its axis"));
        }
        let wide = spots.iter().map(|p| p[0]).fold(0.0, f64::max);
        let low = spots.iter().map(|p| p[1]).fold(f64::INFINITY, f64::min);
        let high = spots.iter().map(|p| p[1]).fold(f64::NEG_INFINITY, f64::max);
        let bounds = Bounds {
            lo: [-wide, -wide, low],
            hi: [wide, wide, high],
        };
        out.bounds = out.bounds.union(&bounds);
        boxes.push(bounds);
        senses.push(sense);
        place.push(Some(out.surfaces.len()));
        out.surfaces
            .push(record(feature, &format!("side{i}"), surface));
    }
    let names: Vec<String> = out.surfaces.iter().map(|s| s.name.clone()).collect();
    let mut room = out.bounds;
    for p in [out.bounds.lo, out.bounds.hi] {
        room.include(&p, 0.1 * out.bounds.diagonal());
    }
    // The circle that each corner makes, unless it is on the axis.
    let mut circles: Vec<Option<usize>> = vec![None; n];
    for i in (0..n).filter(|_| n > 1) {
        let before = (i + n - 1) % n;
        let [r, z] = ring.sides[i].start.clone();
        if on_axis(r.v) {
            // The solid opens up or crosses itself when this point moves.
            let sides = [before, i].map(|k| place[k].map(|s| names[s].clone()));
            let [a, b] = sides.map(|s| s.unwrap_or_else(|| format!("{feature}/axis")));
            let moves = r.d.iter().enumerate().filter(|(_, d)| d.abs() > 1e-12);
            out.kinks.extend(moves.map(|(parameter, _)| Kink {
                parameter,
                volume: true,
                between: [a.clone(), b.clone()],
            }));
            continue;
        }
        let (Some(a), Some(b)) = (place[before], place[i]) else {
            return Err(Error::Inconsistent("a side on the axis ends away from it"));
        };
        let (h, k) = (
            ring.shapes[before].heading(true),
            ring.shapes[i].heading(false),
        );
        let mut on = [a, b];
        if (h[0] * k[1] - h[1] * k[0]).abs() < 1e-3 {
            // The sides are tangent, so a surface across them fixes the edge.
            let across = if k[1].abs() > 0.7 {
                around(Kind::Plane, z.clone(), 1.0, zero(), zero())
            } else {
                around(Kind::Cylinder, z.clone(), 1.0, r.clone(), zero())
            };
            on = [b, out.surfaces.len()];
            out.surfaces
                .push(record(feature, &format!("corner{i}"), across));
        }
        let [s, t] = on.map(|k| &out.surfaces[k].shape);
        let mut curve = Curve::trace(s, t, [r.v, 0.0, z.v], &room, CURVE_TOL * size)?;
        if !curve.closed {
            return Err(Error::Inconsistent("a rim did not close"));
        }
        if curve.nodes[0].tangent[1] < 0.0 {
            curve = curve.reversed();
        }
        circles[i] = Some(out.edges.len());
        out.edges.push(Edge {
            on,
            between: [a, b],
            range: (0.0, curve.length()),
            curve: Arc::new(curve),
            ends: None,
        });
    }
    // A cone that ends in a tip on the axis has it at the top of its range.
    let touches = |i: usize| on_axis(ring.shapes[i % n].a[0]);
    for (i, s) in place.iter().enumerate() {
        let Some(s) = *s else { continue };
        if !(touches(i) || touches(i + 1)) {
            continue;
        }
        let s = &mut out.surfaces[s];
        let shape = &ring.shapes[i];
        let below = match s.shape.kind {
            Kind::Cone => s.shape.b > 0.0,
            Kind::Torus => {
                let tip = if touches(i) { shape.a } else { shape.b };
                tip[1] < shape.arc.map_or(tip[1], |a| a.0[1])
            }
            Kind::Spline => s.shape.tip() == Some(s.shape.v_range().0),
            _ => false,
        };
        if below {
            s.source = s.source.upside_down();
            s.shape = s.source.value();
        }
    }
    Ok(Turned {
        out,
        ring,
        size,
        place,
        senses,
        boxes,
        circles,
    })
}

/// Turn a profile once around the z axis.
pub(crate) fn full_turn(feature: &str, sides: &[Side]) -> Result<Solid> {
    let Turned {
        mut out,
        ring,
        place,
        senses,
        boxes,
        circles,
        ..
    } = turned(feature, sides)?;
    let n = ring.sides.len();
    out.clear_poles()?;
    for (i, surface) in place.iter().enumerate() {
        let Some(surface) = *surface else { continue };
        let ends = [(circles[i], true), (circles[(i + 1) % n], false)];
        let ring_of = |(edge, forward): (Option<usize>, bool)| {
            Some(vec![Coedge {
                edge: edge?,
                forward,
            }])
        };
        let loops: Vec<_> = ends.into_iter().filter_map(ring_of).collect();
        let s = &out.surfaces[surface].shape;
        let base = s.has_base() && {
            let p = s.base_side();
            let at = [p[0].hypot(p[1]), p[2]];
            match ring.shapes[i].arc {
                // Only the tip can be a base here.
                None => loops.len() < 2 && s.net.as_ref().is_none_or(|n| n.grid.pinched[0]),
                Some(_) => ring.shapes[i].holds(at, 0.0),
            }
        };
        out.faces.push(crate::solid::Face {
            sense: senses[i],
            base,
            ..face(surface, loops, boxes[i])
        });
    }
    out.check()?;
    Ok(out)
}

/// Divide splines, and arcs around a centre beside the axis, that run from axis to axis.
fn halve_walls(ring: Ring, size: f64) -> Result<Ring> {
    let n = ring.sides.len();
    let mut sides = Vec::new();
    for (i, side) in ring.sides.iter().enumerate() {
        let next = &ring.sides[(i + 1) % n].start;
        let on_axis = |p: &Point2| p[0].v.abs() <= 1e-9 * size;
        let through = n > 1 && on_axis(&side.start) && on_axis(next);
        if let Some(spline) = side.open_spline(next).filter(|_| through) {
            sides.extend(spline.halved());
            continue;
        }
        sides.push(side.clone());
        let Some((centre, ccw)) = &side.arc else {
            continue;
        };
        if through && !on_axis(centre) {
            let [x, y] = [0, 1].map(|k| side.start[k].clone() - centre[k].clone());
            let radius = (x.clone() * x + y.clone() * y).sqrt();
            sides.push(Side {
                start: [centre[0].clone() + radius, centre[1].clone()],
                arc: Some((centre.clone(), *ccw)),
                spline: None,
            });
        }
    }
    let count = sides.len();
    let next = |i: usize| &sides[(i + 1) % count].start;
    let shapes = (0..count).map(|i| sides[i].shape(next(i), count == 1, size));
    let shapes = shapes.collect::<Result<_>>()?;
    Ok(Ring { sides, shapes })
}

/// Turn a profile around the z axis by less than a full turn.
fn part_turn(feature: &str, sides: &[Side], angle: &Var) -> Result<Solid> {
    let Turned {
        mut out,
        ring,
        size,
        place,
        senses,
        mut boxes,
        circles,
    } = turned(feature, sides)?;
    let n = ring.sides.len();
    let on_axis = |i: usize| ring.shapes[i % n].a[0].abs() <= 1e-9 * size;
    // A negative angle ends where a positive one starts.
    let (from, to) = if angle.v > 0.0 {
        (zero(), angle.clone())
    } else {
        (angle.clone(), zero())
    };
    // Planes through the axis: their outward normals, and one across both.
    let spoke = |a: &Var| -> V3<Var> {
        let (s, c) = a.clone().sin_cos();
        [c, s, zero()]
    };
    let quarter = Var::from(0.5 * PI);
    let upright = |out: &Var| Surface {
        x: [0.0, 0.0, 1.0].map(Var::from),
        y: spoke(&(out.clone() - quarter.clone())),
        z: spoke(out),
        ..around(Kind::Plane, zero(), 1.0, zero(), zero())
    };
    let outward = [from.clone() - quarter.clone(), to.clone() + quarter.clone()];
    // Half a turn has one flat side, unless the angle can change.
    let turn = to.clone() - from.clone();
    let half = (turn.v - PI).abs() < 1e-9 && turn.d.iter().all(|d| *d == 0.0);
    let first = out.surfaces.len();
    let mut caps = [first, first];
    for (k, a) in outward.iter().enumerate().take(2 - half as usize) {
        caps[k] = out.surfaces.len();
        let role = ["start", "end"][k];
        out.surfaces.push(record(feature, role, upright(a)));
    }
    // Next to half a turn the two planes hardly define the axis.
    let mut axis = caps;
    if (to.v - from.v).sin().abs() < 1e-3 {
        axis[1] = out.surfaces.len();
        let across = upright(&from);
        out.surfaces.push(record(feature, "axis", across));
    }
    // Vertices, for each corner at the start and at the end.
    let mut corners: Vec<[usize; 2]> = Vec::new();
    for i in (0..n).filter(|_| n > 1) {
        let [r, z] = ring.sides[i].start.clone();
        let here = out.vertices.len();
        if on_axis(i) {
            // A cone's tip has no normal, so a level plane fixes the height.
            let on = vec![axis[0], axis[1], out.surfaces.len()];
            let level = around(Kind::Plane, z.clone(), 1.0, zero(), zero());
            let role = format!("corner{i}");
            out.surfaces.push(record(feature, &role, level));
            let p = [0.0, 0.0, z.v];
            out.vertices.push(Vertex { p, on });
            corners.push([here, here]);
            continue;
        }
        for (k, a) in [&from, &to].into_iter().enumerate() {
            let [x, y, _] = spoke(a).map(|v| v.v * r.v);
            let p = [x, y, z.v];
            let [a, b] = out.edges[circles[i].unwrap()].on;
            let on = vec![a, b, caps[k]];
            out.vertices.push(Vertex { p, on });
        }
        corners.push([here, here + 1]);
    }
    for i in 0..n {
        let Some(c) = circles[i] else { continue };
        let e = &out.edges[c];
        let ends = corners[i].map(|v| out.vertices[v].p);
        let [a, b] = e.on.map(|s| &out.surfaces[s].shape);
        let mut at = [0.0; 2];
        for (t, p) in at.iter_mut().zip(&ends) {
            let near = e.curve.nearest(a, b, p, 1e-6 * size)?;
            *t = near.ok_or(Error::Inconsistent("a rim missed its end"))?.0;
        }
        if at[1] <= at[0] {
            at[1] += e.curve.length();
        }
        let e = &mut out.edges[c];
        (e.range, e.ends) = ((at[0], at[1]), Some(corners[i]));
    }
    // The profile's sides at the start and at the end, and those on the axis.
    let mut lines: Vec<[usize; 2]> = Vec::new();
    for (i, wall) in place.iter().enumerate() {
        let here = out.edges.len();
        let next = (i + 1) % n;
        let count = if wall.is_some() { 2 } else { !half as usize };
        for k in 0..count {
            let on = wall.map_or(axis, |w| [w, caps[k]]);
            let [a, b] = on.map(|s| &out.surfaces[s].shape);
            let ends = (n > 1).then(|| [i, next].map(|i| corners[i][k]));
            let (curve, range) = if ring.sides[i].spline.is_some() {
                let [x, y, _] = spoke([&from, &to][k]).map(|v| v.v);
                let place = |p: [f64; 2]| [x * p[0], y * p[0], p[1]];
                let shape = &ring.shapes[i];
                let side = ring.sides[i].strand(&ring.sides[next].start, shape, false);
                let at = |t: f64| {
                    let (p, way) = side.sample(t);
                    Ok((place(p), place(way)))
                };
                let curve = side.edge(a, b, &at, CURVE_TOL * size)?;
                let len = curve.length();
                (curve, (0.0, len))
            } else if ring.sides[i].arc.is_some() {
                let place = |p: [f64; 2]| {
                    let [x, y, _] = spoke([&from, &to][k]).map(|v| v.v);
                    [x * p[0], y * p[0], p[1]]
                };
                let start = place(ring.shapes[i].a);
                let way = place(ring.shapes[i].heading(false));
                let to = ends.map(|e| out.vertices[e[1]].p);
                match ring.shapes[i].arc {
                    // The circle goes on beyond the poles, where the wall ends.
                    Some((_, _, _, sweep)) if a.pole().is_some() && to.is_some() => {
                        let at = |t: f64| {
                            let (p, d) = ring.shapes[i].along(t);
                            Ok((place(p), place(d)))
                        };
                        let count = (sweep.abs() / 0.5).ceil() as usize;
                        let spans: Vec<f64> =
                            (0..=count).map(|k| k as f64 / count as f64).collect();
                        let mut curve = Curve::fitted(a, b, &at, &spans, false, CURVE_TOL * size)?;
                        curve.pinned = [i, next].map(on_axis);
                        let len = curve.length();
                        (curve, (0.0, len))
                    }
                    _ => arc_edge(a, b, start, to, way)?,
                }
            } else {
                let [p, q] = ends.unwrap().map(|v| out.vertices[v].p);
                // The surfaces do not give the direction at a tip.
                let tip = [i, next].map(|i| on_axis(i) && a.kind == Kind::Cone);
                let mut line = if tip[0] {
                    Curve::line(a, b, q, p).reversed()
                } else {
                    Curve::line(a, b, p, q)
                };
                line.pinned = tip;
                let len = line.length();
                (line, (0.0, len))
            };
            let between = wall.map_or(caps, |w| [w, caps[k]]);
            out.edges.push(Edge {
                on,
                between,
                range,
                curve: Arc::new(curve),
                ends,
            });
        }
        lines.push([here, here + (wall.is_some()) as usize]);
    }
    out.clear_poles()?;
    // What the walls sweep over is less than a full turn.
    let swept = |b: &Bounds, near: f64| {
        let [far, low, high] = [b.hi[0], b.lo[2], b.hi[2]];
        let mut room = Bounds::empty();
        let mut reach = |r: f64, a: f64| {
            let (s, c) = a.sin_cos();
            for z in [low, high] {
                room.include(&[r * c, r * s, z], 0.0);
            }
        };
        for a in [from.v, to.v] {
            reach(near, a);
            reach(far, a);
        }
        let quarters = (from.v / FRAC_PI_2).ceil() as i32..=(to.v / FRAC_PI_2).floor() as i32;
        quarters.for_each(|k| reach(far, k as f64 * FRAC_PI_2));
        room
    };
    out.bounds = Bounds::empty();
    for (i, b) in boxes
        .iter_mut()
        .enumerate()
        .filter(|(i, _)| place[*i].is_some())
    {
        let shape = &ring.shapes[i];
        let mut near = shape.a[0].min(shape.b[0]);
        if let Some(([r, z], radius, ..)) = shape.arc {
            if shape.holds([r - radius, z], 0.0) {
                near = r - radius;
            }
        }
        *b = swept(b, near.max(0.0));
        out.bounds = out.bounds.union(b);
    }
    let go = |edge: usize, forward: bool| Coedge { edge, forward };
    for (i, wall) in place.iter().enumerate() {
        let Some(wall) = *wall else { continue };
        let [start, end] = lines[i];
        let loops = if n == 1 {
            vec![vec![go(start, false)], vec![go(end, true)]]
        } else {
            let rim = |i: usize, forward: bool| circles[i % n].map(|c| go(c, forward));
            let around = [
                Some(go(start, false)),
                rim(i, true),
                Some(go(end, true)),
                rim(i + 1, false),
            ];
            vec![around.into_iter().flatten().collect()]
        };
        let s = &out.surfaces[wall].shape;
        let base = s.has_base() && ring.sides[i].arc.is_some() && {
            let p = s.base_side();
            let at = [p[0].hypot(p[1]), p[2]];
            let turn = (p[1].atan2(p[0]) - from.v).rem_euclid(TAU);
            ring.shapes[i].holds(at, 0.0) && turn < to.v - from.v
        };
        out.faces.push(crate::solid::Face {
            sense: senses[i],
            base,
            ..face(wall, loops, boxes[i])
        });
    }
    let mut ends = [vec![], vec![]];
    for (i, [start, end]) in lines.into_iter().enumerate() {
        if place[i].is_some() || !half {
            ends[0].push(go(start, true));
            ends[1].push(go(end, false));
        }
    }
    let ends = if half {
        vec![ends.concat()]
    } else {
        ends.to_vec()
    };
    for (coedges, surface) in ends.into_iter().zip(caps) {
        close_face(&mut out, surface, &coedges)?;
    }
    out.check()?;
    Ok(out)
}

/// A tube of radius `minor` around a circle of radius `major` in the xy plane.
pub fn torus(feature: &str, major: Var, minor: Var) -> Result<Solid> {
    if !(minor.v > 0.0 && major.v > minor.v && major.v.is_finite()) {
        return Err(Error::InvalidInput(
            "a torus needs a tube thinner than its ring",
        ));
    }
    let start = [major.clone() + minor, zero()];
    full_turn(
        feature,
        &[Side {
            start,
            arc: Some(([major, zero()], true)),
            spline: None,
        }],
    )
}

/// Turn a profile around an axis in its plane, by an angle in radians.
pub fn revolve(
    feature: &str,
    frame: &Frame,
    ring: &[Side],
    axis_at: &V3<Var>,
    axis: &V3<Var>,
    angle: &Var,
) -> Result<Solid> {
    let frame = frame.square()?;
    let axis = direction(axis)?;
    let normal = cross(&frame.x, &frame.y);
    let gap = dot(&sub(axis_at, &frame.origin), &normal);
    let tilt = dot(&axis, &normal);
    let mut size: f64 = 0.0;
    for v in ring.iter().flat_map(|s| &s.start) {
        size = size.max(v.v.abs());
    }
    let off = |v: &Var, tol: f64| v.v.abs() > tol || v.d.iter().any(|d| d.abs() > 1e-9);
    if off(&gap, 1e-9 * size) || off(&tilt, 1e-9) {
        return Err(Error::InvalidInput(
            "the axis does not lie in the profile's plane",
        ));
    }
    // Measure distances from the axis towards the side the profile is on.
    let mut out = direction(&cross(&axis, &normal))?;
    let reach = |p: &Point2, out: &V3<Var>| dot(&sub(&frame.place(p), axis_at), out);
    let seen = |out: &V3<Var>| -> Vec<Side> {
        let flat = |p: &Point2| [reach(p, out), reach(p, &axis)];
        // Which way the profile runs, seen in distance and height.
        let keeps = dot(&cross(out, &axis), &normal).v > 0.0;
        ring.iter().map(|s| s.seen(flat, keeps)).collect()
    };
    let mut sides = seen(&out);
    // The ends of an arc can all lie on the axis.
    let shapes = Ring::new(sides.clone(), size)?.shapes;
    let far = shapes.iter().flat_map(|s| [s.a[0], s.middle()[0]]);
    if far.fold(0.0, |a: f64, b| if b.abs() > a.abs() { b } else { a }) < 0.0 {
        out = out.map(|v| -v);
        sides = seen(&out);
    }
    let sweep = angle.v.abs();
    if !(sweep > 1e-6 && sweep < TAU + 1e-9) {
        return Err(Error::InvalidInput(
            "a revolve needs an angle up to a full turn",
        ));
    }
    let mut solid = if sweep > TAU - 1e-9 {
        full_turn(feature, &sides)?
    } else {
        part_turn(feature, &sides, angle)?
    };
    // The angle has only a one-sided rate at a full turn.
    if sweep > TAU - 1e-9 {
        let moves = angle.d.iter().enumerate().filter(|(_, d)| d.abs() > 1e-12);
        solid.kinks.extend(moves.map(|(parameter, _)| Kink {
            parameter,
            volume: true,
            between: ["start", "end"].map(|e| format!("{feature}/{e}")),
        }));
    }
    let side = cross(&axis, &out);
    let turn = std::array::from_fn(|i| [out[i].clone(), side[i].clone(), axis[i].clone()]);
    Ok(solid.placed(&Placement {
        turn,
        mirror: false,
        scale: Var::from(1.0),
        shift: axis_at.clone(),
    }))
}
