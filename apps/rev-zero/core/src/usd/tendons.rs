//! What a tendon looks like: a cord round the points and rollers on its path, as they are now.
//!
//! USD has no shape for a tendon, only its path (`mjc:path`), and the path changes with every joint. So the cord is
//! made again wherever the joints put its points: straight between two of them, round where it bends, and lying on
//! the rollers. It keeps its volume. Pulled longer it gets thinner, and a muscle that shortens gets thicker.
//!
//! The attributes here are MuJoCo's own, but for its cross-section and the two that make a muscle.

use std::f64::consts::{PI, TAU};
use std::hash::Hasher as _;

use openrscad_geom::Mesh;
use openusd::sdf::Path;
use openusd::usd::{Prim, Stage};
use openusd::vt::Value;
use openusd_schemas::geom::XformCache;

use super::coil::Coil;
use super::{Space, failed, matrix};
use crate::engine::EngineError;
use crate::kernel::{Identity, KeyHasher, Recipe, Region, Shape, ShapeKey, Stop};
use crate::matrix::Matrix;
use crate::parts::DisplayMode;

const IDENTITY: Identity = Identity { id: "tendon", version: "2" };

/// The cross-section of the cord, or of the wire of a coil, in the assembly's unit of length, squared.
const AREA: &str = "tau:tendon:area";
/// The volume of the muscle that it begins with. Without one it is a tendon from end to end.
const VOLUME: &str = "tau:muscle:volume";
/// How much of the path, from its far end, is tendon and not muscle.
const CORD: &str = "tau:muscle:tendonLength";
/// How many turns it is wound in. It is a spring then, and not a cord.
const COILS: &str = "tau:tendon:coils";
/// From the middle of the coil to the middle of its wire, at the length that it has at rest.
const COIL_RADIUS: &str = "tau:tendon:coilRadius";
const REST: &str = "mjc:springlength";

/// Corners round the cord. Neighbours meet at less than the angle that shows as an edge.
const SIDES: usize = 16;
/// How far the cord turns between two of its rings, in radians.
const TURN: f64 = 0.3;
/// Rings along a muscle.
const SWELL: usize = 24;
/// The tendon at the end of a muscle, which has the colour of its material.
const PALE: [f32; 4] = [0.914, 0.904, 0.872, 1.0];

type V3 = [f64; 3];

fn along(a: V3, b: V3, share: f64) -> V3 {
    std::array::from_fn(|i| a[i] + b[i] * share)
}

fn dot(a: V3, b: V3) -> f64 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

fn cross(a: V3, b: V3) -> V3 {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

fn length(a: V3) -> f64 {
    dot(a, a).sqrt()
}

fn way(from: V3, to: V3) -> V3 {
    let apart = along(to, from, -1.0);
    apart.map(|c| c / length(apart).max(1e-12))
}

/// Whether two lines in a plane cross between their ends.
fn meet([a, b]: [[f64; 2]; 2], [c, d]: [[f64; 2]; 2]) -> bool {
    let turn = |p: [f64; 2], q: [f64; 2], r: [f64; 2]| (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
    turn(a, b, c) * turn(a, b, d) < 0.0 && turn(c, d, a) * turn(c, d, b) < 0.0
}

/// Something round that a cord runs over, in millimetres.
struct Roller {
    middle: V3,
    axis: V3,
    radius: f64,
    /// A point on the side that the cord passes on.
    side: Option<V3>,
}

impl Roller {
    /// The points at which a cord from one point to another lies on the roller. None when it runs past without touching.
    fn over(&self, from: V3, to: V3) -> Vec<V3> {
        // Looked at along the axis, where the roller is a circle.
        let across = if self.axis[0].abs() < 0.9 { [1.0, 0.0, 0.0] } else { [0.0, 1.0, 0.0] };
        let u = cross(self.axis, across).map(|c| c / length(cross(self.axis, across)));
        let v = cross(self.axis, u);
        let flat = |p: V3| {
            let p = along(p, self.middle, -1.0);
            ([dot(p, u), dot(p, v)], dot(p, self.axis))
        };
        let ((a, low), (b, high)) = (flat(from), flat(to));
        let (far_a, far_b) = (a[0].hypot(a[1]), b[0].hypot(b[1]));
        if far_a <= self.radius || far_b <= self.radius {
            return Vec::new();
        }
        let side = self.side.map(|side| flat(side).0);
        let step = [b[0] - a[0], b[1] - a[1]];
        let share = (-(a[0] * step[0] + a[1] * step[1]) / (step[0].powi(2) + step[1].powi(2)).max(1e-18)).clamp(0.0, 1.0);
        let near = [a[0] + step[0] * share, a[1] + step[1] * share];
        let same_side = side.is_none_or(|side| side[0] * near[0] + side[1] * near[1] > 0.0);
        if near[0].hypot(near[1]) >= self.radius && same_side {
            return Vec::new();
        }
        // It leaves for the circle on a tangent, one way round or the other.
        let around = |turn: f64| {
            let start = a[1].atan2(a[0]) + turn * (self.radius / far_a).acos();
            let end = b[1].atan2(b[0]) - turn * (self.radius / far_b).acos();
            (start, (turn * (end - start)).rem_euclid(TAU))
        };
        let (left, right) = (around(1.0), around(-1.0));
        let turn = match side {
            Some(side) => {
                let towards = |(start, sweep): (f64, f64), turn: f64| {
                    let middle = start + turn * sweep / 2.0;
                    middle.cos() * side[0] + middle.sin() * side[1]
                };
                // Under a wheel whose two strands go up, both ways round pass below it. In one of them the strands cross.
                let on = |turn: f64| [self.radius * turn.cos(), self.radius * turn.sin()];
                let crosses = |(start, sweep): (f64, f64), turn: f64| meet([a, on(start)], [on(start + turn * sweep), b]);
                match (crosses(left, 1.0), crosses(right, -1.0)) {
                    (false, true) => 1.0,
                    (true, false) => -1.0,
                    _ if towards(left, 1.0) >= towards(right, -1.0) => 1.0,
                    _ => -1.0,
                }
            }
            None if left.1 <= right.1 => 1.0,
            None => -1.0,
        };
        let (start, sweep) = if turn > 0.0 { left } else { right };
        // The two tangents have passed each other: it only just does not touch.
        if sweep > 1.5 * PI {
            return Vec::new();
        }
        let reach = |far: f64| (far * far - self.radius * self.radius).max(0.0).sqrt();
        let whole = reach(far_a) + self.radius * sweep + reach(far_b);
        let steps = (sweep / TURN).ceil().max(1.0) as usize;
        (0..=steps)
            .map(|i| {
                let gone = sweep * i as f64 / steps as f64;
                let (sin, cos) = (start + turn * gone).sin_cos();
                let on_axis = low + (high - low) * (reach(far_a) + self.radius * gone) / whole;
                std::array::from_fn(|k| {
                    self.middle[k] + self.radius * (cos * u[k] + sin * v[k]) + on_axis * self.axis[k]
                })
            })
            .collect()
    }
}

enum Passes {
    Through(V3),
    Over(Roller),
}

/// The line that the cord follows. Rollers stand between two points; the first and last are points.
fn course(path: &[Passes], thick: f64) -> Vec<V3> {
    let mut line: Vec<(V3, bool)> = Vec::new();
    for (index, passes) in path.iter().enumerate() {
        match passes {
            Passes::Through(point) => line.push((*point, true)),
            Passes::Over(roller) => {
                if let (Some((from, _)), Some(Passes::Through(to))) = (line.last(), path.get(index + 1)) {
                    line.extend(roller.over(*from, *to).into_iter().map(|point| (point, false)));
                }
            }
        }
    }
    line.dedup_by(|a, b| length(along(a.0, b.0, -1.0)) < 1e-6);
    // At a point it bends in a small curve, not in a corner.
    let mut course = Vec::with_capacity(line.len() * 2);
    for (index, (point, bends)) in line.iter().enumerate() {
        let (Some((before, _)), Some((after, _)), true) = (index.checked_sub(1).and_then(|i| line.get(i)), line.get(index + 1), bends)
        else {
            course.push(*point);
            continue;
        };
        let turn = dot(way(*before, *point), way(*point, *after)).clamp(-1.0, 1.0).acos();
        if turn < 0.02 {
            course.push(*point);
            continue;
        }
        let room = length(along(*before, *point, -1.0)).min(length(along(*after, *point, -1.0)));
        let cut = (room * 0.45).min(thick * 3.0);
        let (enter, leave) = (along(*point, way(*point, *before), cut), along(*point, way(*point, *after), cut));
        let steps = (1.5 * turn / TURN).ceil() as usize + 1;
        course.extend((0..=steps).map(|i| {
            let t = i as f64 / steps as f64;
            along(along(enter.map(|c| c * (1.0 - t).powi(2)), *point, 2.0 * t * (1.0 - t)), leave, t * t)
        }));
    }
    course
}

/// A muscle at the beginning of a cord: how much of it there is, and how long the tendon after it is.
struct Muscle {
    volume: f64,
    cord: f64,
}

/// The cord along a line. `stretch` is how much longer than at rest it is, as a share: its volume stays.
fn tube(mut line: Vec<V3>, area: f64, muscle: Option<&Muscle>, stretch: f64) -> Shaped {
    let measured = |line: &[V3]| -> Vec<f64> {
        let mut gone = 0.0;
        let steps = line.windows(2).map(|pair| {
            gone += length(along(pair[1], pair[0], -1.0));
            gone
        });
        std::iter::once(0.0).chain(steps).collect()
    };
    let thin = (area / PI / (1.0 + stretch).max(0.1)).sqrt();
    let mut at = measured(&line);
    let belly = muscle.map(|muscle| (muscle.volume, at.last().unwrap_or(&0.0) - muscle.cord)).filter(|(_, long)| *long > 1e-6);
    if let Some((_, long)) = belly {
        // Rings close enough together for its shape.
        let mut finer = Vec::new();
        for (index, pair) in line.windows(2).enumerate() {
            let step = at[index + 1] - at[index];
            let parts = if at[index] < long { (step / long * SWELL as f64).ceil().max(1.0) as usize } else { 1 };
            finer.extend((0..parts).map(|i| along(pair[0], along(pair[1], pair[0], -1.0), i as f64 / parts as f64)));
        }
        finer.extend(line.last().copied());
        line = finer;
        at = measured(&line);
    }
    let radius = |at: f64| match belly {
        // Its cross-section swells as half a wave, which holds 2/π of its greatest for the whole length.
        Some((volume, long)) if at < long => thin.max((volume / (2.0 * long) * (PI * at / long).sin().max(0.0)).sqrt()),
        _ => thin,
    };
    let mut across: Option<V3> = None;
    let rings: Vec<[V3; SIDES]> = line
        .iter()
        .enumerate()
        .map(|(index, point)| {
            let ahead = way(line[index.saturating_sub(1)], line[(index + 1).min(line.len() - 1)]);
            // Carried on from ring to ring, so that the cord does not twist.
            let start = across.unwrap_or(if ahead[0].abs() < 0.9 { [1.0, 0.0, 0.0] } else { [0.0, 1.0, 0.0] });
            let flat = along(start, ahead, -dot(start, ahead));
            let u = flat.map(|c| c / length(flat).max(1e-12));
            let v = cross(ahead, u);
            across = Some(u);
            let thick = radius(at[index]);
            std::array::from_fn(|side| {
                let (sin, cos) = (TAU * side as f64 / SIDES as f64).sin_cos();
                along(along(*point, u, thick * cos), v, thick * sin)
            })
        })
        .collect();
    // Where the muscle ends and the tendon begins.
    let joint = belly.map_or(0, |(_, long)| at.iter().rposition(|at| *at < long).map_or(0, |last| last + 1));
    let joint = joint.min(rings.len() - 1);
    Shaped {
        muscle: (joint > 0).then(|| closed(&rings[..=joint])),
        cord: (joint + 1 < rings.len()).then(|| closed(&rings[joint..])),
    }
}

struct Shaped {
    muscle: Option<Mesh>,
    cord: Option<Mesh>,
}

/// A skin over rings, with a lid at each end.
fn closed(rings: &[[V3; SIDES]]) -> Mesh {
    let corner = |ring: usize, side: usize| (ring * SIDES + side % SIDES) as u32;
    let mut tris = Vec::with_capacity(rings.len() * SIDES * 2);
    for ring in 1..rings.len() {
        for side in 0..SIDES {
            let (a, b, c, d) = (corner(ring - 1, side), corner(ring - 1, side + 1), corner(ring, side), corner(ring, side + 1));
            tris.extend([[a, b, d], [a, d, c]]);
        }
    }
    let last = rings.len() - 1;
    for side in 1..SIDES - 1 {
        tris.push([corner(0, 0), corner(0, side + 1), corner(0, side)]);
        tris.push([corner(last, 0), corner(last, side), corner(last, side + 1)]);
    }
    Mesh { verts: rings.concat(), tris }
}

/// A tendon's shape, in millimetres.
pub(super) struct Cord {
    key: ShapeKey,
    shaped: Shaped,
}

impl Recipe for Cord {
    fn key(&self) -> ShapeKey {
        self.key
    }

    fn build(&self, _stop: &Stop) -> Result<Shape, EngineError> {
        let pale = self.shaped.muscle.is_some().then_some(PALE);
        let muscle = self.shaped.muscle.iter().filter_map(|mesh| Region::new(mesh, None, DisplayMode::Solid));
        let cord = self.shaped.cord.iter().filter_map(|mesh| Region::new(mesh, pale, DisplayMode::Solid));
        let regions = muscle.chain(cord).collect();
        Ok(Shape { regions, ..Shape::default() })
    }
}

fn number(prim: &Prim, name: &str) -> Result<Option<f64>, EngineError> {
    Ok(match prim.attribute(name).get::<Value>().map_err(failed)? {
        Some(Value::Float(value)) => Some(f64::from(value)),
        Some(Value::Double(value)) => Some(value),
        _ => None,
    }
    .filter(|value| value.is_finite() && *value > 0.0))
}

fn indices(prim: &Prim, name: &str) -> Result<Option<Vec<i32>>, EngineError> {
    Ok(match prim.attribute(name).get::<Value>().map_err(failed)? {
        Some(Value::IntVec(indices)) => Some(indices.to_vec()),
        _ => None,
    })
}

/// Whether this is a tendon that runs through space. One that only ties joints together has no path to show.
pub(crate) fn is_one(prim: &Prim) -> Result<bool, EngineError> {
    let named = prim.type_name().map_err(failed)?.is_some_and(|name| name.as_str() == "MjcTendon");
    let fixed = matches!(prim.attribute("mjc:type").get::<Value>().map_err(failed)?, Some(Value::Token(kind)) if kind == "fixed");
    Ok(named && !fixed)
}

/// The shape of a tendon where the joints of the stage have put its path. The error is what is wrong with it, in words.
pub(super) fn recipe(
    stage: &Stage,
    prim: &Prim,
    space: &Space,
    places: &mut XformCache,
) -> Result<Result<Cord, String>, EngineError> {
    let millimetres = space.to_ours.determinant().abs().cbrt();
    let Some(area) = number(prim, AREA)? else { return Ok(Err(format!("it needs {AREA} to be shown"))) };
    let targets = |name: &str| prim.relationship(name).targets().map_err(failed);
    let (points, sides) = (targets("mjc:path")?, targets("mjc:sideSites")?);
    let order = indices(prim, "mjc:path:indices")?.unwrap_or_else(|| (0..points.len() as i32).collect());
    let beside = indices(prim, "mjc:sideSites:indices")?.unwrap_or_default();
    let mut placed = |path: &Path| -> Result<Option<(Prim, Matrix)>, EngineError> {
        let prim = stage.prim(path.clone()).map_err(failed)?;
        if !prim.is_valid().map_err(failed)? {
            return Ok(None);
        }
        let world = matrix(places.local_to_world_transform(&prim).map_err(failed)?);
        Ok(Some((prim, space.to_ours.then_inside(&world))))
    };
    let mut path = Vec::with_capacity(order.len());
    for (index, target) in order.iter().enumerate() {
        let target = usize::try_from(*target).ok().and_then(|target| points.get(target));
        let Some((point, place)) = target.map(&mut placed).transpose()?.flatten() else {
            return Ok(Err("its path names something that is not there".to_owned()));
        };
        let middle = place.apply([0.0; 3]);
        // A site is a point, whatever it is drawn as.
        if !point.is_a("Cylinder").map_err(failed)? || point.has_api_schema("MjcSiteAPI").map_err(failed)? {
            path.push(Passes::Through(middle));
            continue;
        }
        let axis = match point.attribute("axis").get::<Value>().map_err(failed)? {
            Some(Value::Token(axis)) if axis == "X" => [1.0, 0.0, 0.0],
            Some(Value::Token(axis)) if axis == "Y" => [0.0, 1.0, 0.0],
            _ => [0.0, 0.0, 1.0],
        };
        let side = beside.get(index).and_then(|side| usize::try_from(*side).ok()).and_then(|side| sides.get(side));
        path.push(Passes::Over(Roller {
            middle,
            axis: way(middle, place.apply(axis)),
            radius: number(&point, "radius")?.unwrap_or(1.0) * millimetres,
            side: side.map(&mut placed).transpose()?.flatten().map(|(_, place)| place.apply([0.0; 3])),
        }));
    }
    if path.len() < 2 || !matches!((path.first(), path.last()), (Some(Passes::Through(_)), Some(Passes::Through(_)))) {
        return Ok(Err("its path has to begin and end at a point".to_owned()));
    }
    let area = area * millimetres * millimetres;
    let muscle = number(prim, VOLUME)?.map(|volume| volume * millimetres.powi(3));
    let cord = number(prim, CORD)?.unwrap_or(0.0) * millimetres;
    let muscle = muscle.map(|volume| Muscle { volume, cord });
    let wire = (area / PI).sqrt();
    let line = match number(prim, COILS)? {
        None => course(&path, wire),
        Some(turns) => {
            let [Passes::Through(from), Passes::Through(to)] = path[..] else {
                return Ok(Err("a spring runs straight between two points".to_owned()));
            };
            let Some(radius) = number(prim, COIL_RADIUS)? else {
                return Ok(Err(format!("a spring needs {COIL_RADIUS} to be shown")));
            };
            let long = length(along(to, from, -1.0));
            let rest = match prim.attribute(REST).get::<Value>().map_err(failed)? {
                // A length of none and one: a string, which is at rest at any length up to that.
                Some(Value::DoubleVec(lengths)) => lengths.last().map(|rest| rest * millimetres),
                _ => None,
            };
            Coil { turns, radius: radius * millimetres, rest: rest.unwrap_or(long), wire }.between(from, to)
        }
    };
    if line.len() < 2 || !line.as_flattened().iter().all(|c| c.is_finite()) {
        return Ok(Err("its path has no length".to_owned()));
    }
    // At rest nothing pulls on it.
    let shaped = tube(line, area, muscle.as_ref(), 0.0);
    let mut hasher = KeyHasher::new(IDENTITY);
    for mesh in shaped.muscle.iter().chain(&shaped.cord) {
        hasher.write_usize(mesh.verts.len());
        mesh.verts.as_flattened().iter().for_each(|v| hasher.write_u64(v.to_bits()));
    }
    Ok(Ok(Cord { key: hasher.key(), shaped }))
}
