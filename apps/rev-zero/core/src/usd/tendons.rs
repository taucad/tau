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
#[cfg(feature = "physics")]
use openusd::usd::PrimPredicate;
use openusd::usd::{Prim, Stage};
use openusd::vt::Value;
use openusd_schemas::geom::XformCache;

use super::coil::Coil;
use super::skin::{self, SIDES};
#[cfg(feature = "physics")]
use super::Space;
use super::{failed, matrix};
use crate::codec::{Reader, Writer};
use crate::electronics::open::hang;
use crate::engine::EngineError;
use crate::kernel::{Identity, KeyHasher, Recipe, Region, Shape, ShapeKey, Stop};
use crate::matrix::Matrix;
use crate::parts::DisplayMode;
use crate::protocol::library::PIECES;
use crate::saved::{point_in, point_out};

const IDENTITY: Identity = Identity { id: "tendon", version: "3" };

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

/// How far the cord turns between two of its rings, in radians.
const TURN: f64 = 0.3;
/// Steps along a muscle.
const SWELL: usize = 24;
/// Rings for each point that a cord bends at, and for each roller. They go to where it bends most.
const AT_A_POINT: usize = 6;
const ON_A_ROLLER: usize = 8;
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
#[derive(Clone, Debug, PartialEq)]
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

#[derive(Clone, Debug, PartialEq)]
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
#[derive(Clone, Debug, PartialEq)]
struct Muscle {
    volume: f64,
    cord: f64,
}

/// So many points along a part of a line, from one length to another. They stand closest where it turns most, so that a
/// cord has as many of them however it runs.
fn spread(line: &[V3], (from, to): (f64, f64), count: usize) -> Vec<(V3, f64)> {
    let steps: Vec<f64> = line.windows(2).map(|pair| length(along(pair[1], pair[0], -1.0))).collect();
    let turns: Vec<f64> = (0..line.len())
        .map(|i| match (i.checked_sub(1).and_then(|i| line.get(i)), line.get(i + 1)) {
            (Some(before), Some(after)) => dot(way(*before, line[i]), way(line[i], *after)).clamp(-1.0, 1.0).acos(),
            _ => 0.0,
        })
        .collect();
    let (whole, turned) = (steps.iter().sum::<f64>().max(1e-9), turns.iter().sum::<f64>());
    // Each step counts for how much it turns, and a little for how long it is.
    let long = (0.3 + 0.15 * turned) / whole;
    let mut marks = vec![(0.0, 0.0)];
    for (i, step) in steps.iter().enumerate() {
        let (gone, counted) = marks[i];
        marks.push((gone + step, counted + step * long + (turns[i] + turns[i + 1]) / 2.0));
    }
    // The place on the line where `of` its two measures has a value.
    let place = |value: f64, of: fn(&(f64, f64)) -> f64| {
        let step = marks.partition_point(|mark| of(mark) < value).clamp(1, marks.len() - 1);
        let (low, high) = (of(&marks[step - 1]), of(&marks[step]));
        (step, ((value - low) / (high - low).max(1e-12)).clamp(0.0, 1.0))
    };
    let counted = |gone: f64| {
        let (step, share) = place(gone, |mark| mark.0);
        marks[step - 1].1 + (marks[step].1 - marks[step - 1].1) * share
    };
    let (first, last) = (counted(from), counted(to));
    (0..count)
        .map(|i| {
            let (step, share) = place(first + (last - first) * i as f64 / (count - 1).max(1) as f64, |mark| mark.1);
            let (before, after) = (line[step - 1], line[step]);
            (along(before, along(after, before, -1.0), share), marks[step - 1].0 + steps[step - 1] * share)
        })
        .collect()
}

/// A place on the path, and the bodies that carry it and the point beside it.
#[derive(Clone, Debug, PartialEq)]
struct Step {
    passes: Passes,
    on: Option<usize>,
    beside: Option<usize>,
}

/// A tendon or a jumper as the drawing has it, in millimetres, for drawing it again when things have moved.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Drawn {
    path: Vec<Step>,
    area: f64,
    muscle: Option<Muscle>,
    /// How it is wound, if it is a spring.
    coil: Option<Coil>,
    /// It is a jumper, and its path is the four points that one hangs between.
    hangs: bool,
    /// Where the first corner of its first ring is. It stays, so that the cord does not turn when it moves a little.
    across: V3,
}

type Rings = Vec<[V3; SIDES]>;

impl Drawn {
    /// The points of its shape, one list for each region, with the bodies where `moved` says: from where they are in the
    /// drawing to where they are now. There are always as many, in the same order, and with nothing moved they are those
    /// of the drawing. `stretch` is how much longer than at rest a force makes it, as a share.
    pub(crate) fn follow(&self, moved: impl Fn(usize) -> Matrix, stretch: f64) -> Vec<Vec<V3>> {
        let (muscle, cord) = self.rings(&moved, stretch);
        muscle.into_iter().chain([cord]).map(|rings| rings.concat()).collect()
    }

    /// Its shape as the drawing has it, one mesh for each region.
    pub(crate) fn at_rest(&self) -> Vec<Mesh> {
        let (muscle, cord) = self.rings(&|_| Matrix::IDENTITY, 0.0);
        muscle.iter().chain([&cord]).map(|rings| closed(rings)).collect()
    }

    /// How many regions its shape has.
    pub(crate) fn regions(&self) -> usize {
        if self.muscle.is_some() { 2 } else { 1 }
    }

    /// The bodies that carry something of its path.
    pub(crate) fn bodies(&self) -> impl Iterator<Item = usize> + '_ {
        self.path.iter().flat_map(|step| [step.on, step.beside]).flatten()
    }

    /// The line that it follows.
    fn line(&self, moved: &dyn Fn(usize) -> Matrix) -> Vec<V3> {
        let put = |point: V3, on: Option<usize>| on.map_or(point, |body| moved(body).apply(point));
        let path: Vec<Passes> = self
            .path
            .iter()
            .map(|step| match &step.passes {
                Passes::Through(point) => Passes::Through(put(*point, step.on)),
                Passes::Over(roller) => {
                    let middle = put(roller.middle, step.on);
                    Passes::Over(Roller {
                        middle,
                        axis: way(middle, put(along(roller.middle, roller.axis, 1.0), step.on)),
                        radius: roller.radius,
                        side: roller.side.map(|side| put(side, step.beside)),
                    })
                }
            })
            .collect();
        match (&self.coil, &path[..]) {
            (Some(coil), [Passes::Through(from), Passes::Through(to)]) => coil.between(*from, *to),
            (None, [Passes::Through(from), Passes::Through(out), Passes::Through(back), Passes::Through(to)]) if self.hangs => {
                let line: Vec<Passes> = hang([*from, *out, *back, *to]).into_iter().map(Passes::Through).collect();
                course(&line, (self.area / PI).sqrt())
            }
            _ => course(&path, (self.area / PI).sqrt()),
        }
    }

    /// How many rings its cord has.
    fn count(&self) -> usize {
        if self.hangs {
            return 2 + (PIECES as usize - 1) * AT_A_POINT;
        }
        let over = self.path.iter().filter(|step| matches!(step.passes, Passes::Over(_))).count();
        2 + (self.path.len() - over).saturating_sub(2) * AT_A_POINT + over * ON_A_ROLLER
    }

    /// The rings of its muscle and those of its cord. It keeps its volume: pulled longer it gets thinner.
    fn rings(&self, moved: &dyn Fn(usize) -> Matrix, stretch: f64) -> (Option<Rings>, Rings) {
        let line = self.line(moved);
        let whole: f64 = line.windows(2).map(|pair| length(along(pair[1], pair[0], -1.0))).sum();
        let thin = (self.area / PI / (1.0 + stretch).max(0.1)).sqrt();
        // A path shorter than its tendon leaves the muscle next to nothing, but never nothing.
        let belly = self.muscle.as_ref().map(|muscle| (muscle.volume, (whole - muscle.cord).clamp(whole * 0.01, whole * 0.99)));
        let marks = match belly {
            _ if self.coil.is_some() => line.iter().map(|point| (*point, whole)).collect(),
            None => spread(&line, (0.0, whole), self.count()),
            Some((_, long)) => {
                let mut marks = spread(&line, (0.0, long), SWELL + 1);
                marks.extend(spread(&line, (long, whole), self.count()).into_iter().skip(1));
                marks
            }
        };
        let radius = |at: f64| match belly {
            // Its cross-section swells as half a wave, which holds 2/π of its greatest for the whole length.
            Some((volume, long)) if at < long => thin.max((volume / (2.0 * long) * (PI * at / long).sin().max(0.0)).sqrt()),
            _ => thin,
        };
        let mut across = self.across;
        let rings: Rings = marks
            .iter()
            .enumerate()
            .map(|(index, (point, at))| {
                let ahead = way(marks[index.saturating_sub(1)].0, marks[(index + 1).min(marks.len() - 1)].0);
                // Carried on from ring to ring, so that the cord does not twist.
                let mut flat = along(across, ahead, -dot(across, ahead));
                if length(flat) < 1e-3 {
                    flat = least_along(ahead);
                }
                let u = flat.map(|c| c / length(flat).max(1e-12));
                let v = cross(ahead, u);
                across = u;
                let thick = radius(*at);
                std::array::from_fn(|side| {
                    let (sin, cos) = (TAU * side as f64 / SIDES as f64).sin_cos();
                    along(along(*point, u, thick * cos), v, thick * sin)
                })
            })
            .collect();
        match belly {
            Some(_) => (Some(rings[..=SWELL].to_vec()), rings[SWELL..].to_vec()),
            None => (None, rings),
        }
    }
}

impl Drawn {
    pub(crate) fn encode(&self, w: &mut Writer) {
        let body = |w: &mut Writer, body: &usize| w.u64(*body as u64);
        w.list(&self.path, |w, step| {
            w.option(&step.on, body);
            w.option(&step.beside, body);
            match &step.passes {
                Passes::Through(point) => {
                    w.u8(0);
                    point_out(w, point);
                }
                Passes::Over(roller) => {
                    w.u8(1);
                    point_out(w, &roller.middle);
                    point_out(w, &roller.axis);
                    w.f64(roller.radius);
                    w.option(&roller.side, |w, side| point_out(w, side));
                }
            }
        });
        w.f64(self.area);
        w.option(&self.muscle, |w, muscle| {
            w.f64(muscle.volume);
            w.f64(muscle.cord);
        });
        w.option(&self.coil, |w, coil| [coil.turns, coil.radius, coil.rest, coil.wire].into_iter().for_each(|value| w.f64(value)));
        w.u8(u8::from(self.hangs));
        point_out(w, &self.across);
    }

    /// `bodies` is how many there are.
    pub(crate) fn decode(r: &mut Reader<'_>, bodies: usize) -> Option<Self> {
        let body = |r: &mut Reader<'_>| usize::try_from(r.u64()?).ok().filter(|body| *body < bodies);
        let path = r.list(27, |r| {
            let (on, beside) = (r.option(body)?, r.option(body)?);
            let passes = match r.u8()? {
                0 => Passes::Through(point_in(r)?),
                1 => Passes::Over(Roller { middle: point_in(r)?, axis: point_in(r)?, radius: r.f64()?, side: r.option(point_in)? }),
                _ => return None,
            };
            Some(Step { passes, on, beside })
        })?;
        let area = r.f64()?;
        let muscle = r.option(|r| Some(Muscle { volume: r.f64()?, cord: r.f64()? }))?;
        let coil = r.option(|r| Some(Coil { turns: r.f64()?, radius: r.f64()?, rest: r.f64()?, wire: r.f64()? }))?;
        (path.len() >= 2).then_some(Self { path, area, muscle, coil, hangs: r.u8()? != 0, across: point_in(r)? })
    }
}

/// The axis of the drawing that lies most across a direction, made square to it.
fn least_along(ahead: V3) -> V3 {
    let least = (0..3).min_by(|a, b| ahead[*a].abs().total_cmp(&ahead[*b].abs())).unwrap_or(0);
    std::array::from_fn(|i| f64::from(i == least) - ahead[least] * ahead[i])
}

/// A skin over rings, with a lid at each end.
fn closed(rings: &[[V3; SIDES]]) -> Mesh {
    let rings = &rings[..rings.len().min(skin::MOST_RINGS)];
    let tris = (0..skin::triangles(rings.len())).map(|index| skin::triangle(rings.len(), index)).collect();
    Mesh { verts: rings.concat(), tris }
}

/// A tendon's shape, in millimetres.
pub(super) struct Cord {
    key: ShapeKey,
    muscle: Option<Mesh>,
    cord: Mesh,
}

impl Recipe for Cord {
    fn key(&self) -> ShapeKey {
        self.key
    }

    fn build(&self, _stop: &Stop) -> Result<Shape, EngineError> {
        let pale = self.muscle.is_some().then_some(PALE);
        let muscle = self.muscle.iter().filter_map(|mesh| Region::new(mesh, None, DisplayMode::Solid));
        let regions = muscle.chain(Region::new(&self.cord, pale, DisplayMode::Solid)).collect();
        Ok(Shape { regions, ..Shape::default() })
    }
}

/// A jumper, by the points of [`crate::electronics::open::Jumper`] and the bodies that its two seats are on. `None` when it has no length.
pub(super) fn jumper(points: [V3; 4], on: [Option<usize>; 2], radius: f64) -> Option<Drawn> {
    let steps = points.into_iter().zip([on[0], on[0], on[1], on[1]]);
    let path = steps.map(|(point, on)| Step { passes: Passes::Through(point), on, beside: None }).collect();
    let mut drawn = Drawn { path, area: PI * radius * radius, muscle: None, coil: None, hangs: true, across: [0.0; 3] };
    let line = drawn.line(&|_| Matrix::IDENTITY);
    let first = line.windows(2).find(|pair| pair[0] != pair[1])?;
    drawn.across = least_along(way(first[0], first[1]));
    Some(drawn)
}

pub(super) fn shaped(drawn: &Drawn) -> Cord {
    let (muscle, cord) = drawn.rings(&|_| Matrix::IDENTITY, 0.0);
    let (muscle, cord) = (muscle.map(|rings| closed(&rings)), closed(&cord));
    let mut hasher = KeyHasher::new(IDENTITY);
    for mesh in muscle.iter().chain([&cord]) {
        hasher.write_usize(mesh.verts.len());
        mesh.verts.as_flattened().iter().for_each(|v| hasher.write_u64(v.to_bits()));
    }
    Cord { key: hasher.key(), muscle, cord }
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

/// What an export calls the shape that it gives a tendon, before the tendon's own name.
pub(super) const DRAWN: &str = "GeneratedTendon_";

/// Whether this is the shape that an export gave a tendon. The tendon is there too, and is drawn from its path.
pub(super) fn is_drawing(prim: &Path) -> bool {
    prim.ancestors().any(|path| path.name().is_some_and(|name| name.starts_with(DRAWN)))
}

/// Whether this is a tendon that runs through space. One that only ties joints together has no path to show.
pub(crate) fn is_one(prim: &Prim) -> Result<bool, EngineError> {
    let named = prim.type_name().map_err(failed)?.is_some_and(|name| name.as_str() == "MjcTendon");
    let fixed = matches!(prim.attribute("mjc:type").get::<Value>().map_err(failed)?, Some(Value::Token(kind)) if kind == "fixed");
    Ok(named && !fixed)
}

/// All tendons that are shown, each under the path of its prim. `body` says which body carries what is at a path.
#[cfg(feature = "physics")]
pub(crate) fn drawn(
    stage: &Stage,
    space: &Space,
    body: &dyn Fn(&Path) -> Option<usize>,
) -> Result<Vec<(String, Drawn)>, EngineError> {
    let millimetres = space.to_ours.determinant().abs().cbrt();
    let mut places = XformCache::default();
    let mut tendons = Vec::new();
    let top = stage.prim("/").map_err(failed)?;
    for prim in top.filtered_descendants(PrimPredicate::DEFAULT.with_instance_proxies(true)).map_err(failed)? {
        let prim = prim.map_err(failed)?;
        if is_one(&prim)?
            && super::shown(&prim)?
            && let Ok(tendon) = read(stage, &prim, &space.to_ours, millimetres, &mut places, body)?
        {
            tendons.push((prim.path().to_string(), tendon));
        }
    }
    Ok(tendons)
}

/// A tendon where the joints of the stage have put its path. `to_ours` leads from the stage to millimetres, and `millimetres`
/// is the unit that its file measures itself in, which differs in a scene of files. `body` says which body carries what is at a
/// path. The error is what is wrong with it, in words.
pub(super) fn read(
    stage: &Stage,
    prim: &Prim,
    to_ours: &Matrix,
    millimetres: f64,
    places: &mut XformCache,
    body: &dyn Fn(&Path) -> Option<usize>,
) -> Result<Result<Drawn, String>, EngineError> {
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
        Ok(Some((prim, to_ours.then_inside(&world))))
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
            path.push(Step { passes: Passes::Through(middle), on: body(point.path()), beside: None });
            continue;
        }
        let axis = match point.attribute("axis").get::<Value>().map_err(failed)? {
            Some(Value::Token(axis)) if axis == "X" => [1.0, 0.0, 0.0],
            Some(Value::Token(axis)) if axis == "Y" => [0.0, 1.0, 0.0],
            _ => [0.0, 0.0, 1.0],
        };
        let side = beside.get(index).and_then(|side| usize::try_from(*side).ok()).and_then(|side| sides.get(side));
        let side = side.map(&mut placed).transpose()?.flatten();
        path.push(Step {
            on: body(point.path()),
            beside: side.as_ref().and_then(|(side, _)| body(side.path())),
            passes: Passes::Over(Roller {
                middle,
                axis: way(middle, place.apply(axis)),
                radius: number(&point, "radius")?.unwrap_or(1.0) * millimetres,
                side: side.map(|(_, place)| place.apply([0.0; 3])),
            }),
        });
    }
    let is_point = |step: Option<&Step>| step.is_some_and(|step| matches!(step.passes, Passes::Through(_)));
    if path.len() < 2 || !is_point(path.first()) || !is_point(path.last()) {
        return Ok(Err("its path has to begin and end at a point".to_owned()));
    }
    let area = area * millimetres * millimetres;
    let muscle = number(prim, VOLUME)?.map(|volume| volume * millimetres.powi(3));
    let cord = number(prim, CORD)?.unwrap_or(0.0) * millimetres;
    let muscle = muscle.map(|volume| Muscle { volume, cord });
    let coil = match number(prim, COILS)? {
        None => None,
        Some(turns) => {
            let [Step { passes: Passes::Through(from), .. }, Step { passes: Passes::Through(to), .. }] = &path[..] else {
                return Ok(Err("a spring runs straight between two points".to_owned()));
            };
            let Some(radius) = number(prim, COIL_RADIUS)? else {
                return Ok(Err(format!("a spring needs {COIL_RADIUS} to be shown")));
            };
            let long = length(along(*to, *from, -1.0));
            let rest = match prim.attribute(REST).get::<Value>().map_err(failed)? {
                // A length of none and one: a string, which is at rest at any length up to that.
                Some(Value::DoubleVec(lengths)) => lengths.last().map(|rest| rest * millimetres),
                _ => None,
            };
            Some(Coil { turns, radius: radius * millimetres, rest: rest.unwrap_or(long), wire: (area / PI).sqrt() })
        }
    };
    let mut drawn = Drawn { path, area, muscle, coil, hangs: false, across: [0.0; 3] };
    let line = drawn.line(&|_| Matrix::IDENTITY);
    if !line.as_flattened().iter().all(|c| c.is_finite()) || line.windows(2).all(|pair| pair[0] == pair[1]) {
        return Ok(Err("its path has no length".to_owned()));
    }
    drawn.across = least_along(way(line[0], line[1]));
    Ok(Ok(drawn))
}
