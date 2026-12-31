//! Which bodies of a model hold together, without joining them.
//!
//! Every different shape is looked at once, in the space it was made in. Then only the bodies whose boxes are near each
//! other are compared, triangle against triangle, through a tree of boxes. What was found for two of them is kept under
//! the names of both and how one lies to the other, so moving one part asks again only about that part.
//!
//! Nothing here decides by itself: when two surfaces touch is `protocol/contact.rs`, proved in `core/proofs`, and
//! `specs/contact` proves that a tree leaves out nothing that is near, that sweeping leaves out no pair, and that kept
//! answers are the same as fresh ones.

mod near;
mod plan;
mod tree;

use std::collections::{BTreeMap, HashMap};
use std::hash::{Hash as _, Hasher as _};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use openrscad_geom::Mesh;

use crate::engine::EngineError;
use crate::inspect::{self, CONTACT, Point, STANDS, Surface};
use crate::kernel::{Identity, KeyHasher, ShapeKey, Stop};
use crate::matrix::Matrix;
use crate::protocol::{MOST_LOOKS, Nearness, near_reach, nearness, spend};
use near::Triangle;
pub(crate) use plan::{Together, measured};
use tree::{Block, Skin};

/// How closely the triangles of a shape have to follow it.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub(crate) enum Closeness {
    /// Enough to see what is far apart, and what lies flat on something.
    Near,
    /// Enough to tell whether round parts touch.
    Sure,
}

/// The triangles of a shape.
#[derive(Default)]
pub(crate) struct Faces {
    pub mesh: Mesh,
    /// How far each triangle may be from the true surface, in nanometres. Empty when the triangles are the shape.
    pub strays: Vec<u64>,
    pub errors: Vec<String>,
}

/// A shape that can be looked at.
pub(crate) trait Looked: Send + Sync {
    fn key(&self) -> ShapeKey;
    fn faces(&self, close: Closeness, stop: &Stop) -> Result<Faces, EngineError>;
}

/// A shape where a part has it.
#[derive(Clone)]
pub(crate) struct Standing {
    pub shape: Arc<dyn Looked>,
    pub at: Matrix,
    /// The part it belongs to.
    pub part: usize,
}

/// A body of a shape, in the space the shape was made in.
struct Lump {
    skin: Skin,
    points: Vec<Point>,
}

/// The triangles of a shape once it was looked at. They are made again when they are wanted and gone.
struct Solid(Vec<Lump>);

/// What stays known of a body once its triangles are gone.
struct Fact {
    volume: f64,
    moment: Point,
    /// The volumes of the sealed hollows in it, below 0.
    hollows: Vec<f64>,
    triangles: usize,
}

/// What stays known of a shape.
#[derive(Default)]
struct Facts {
    lumps: Vec<Fact>,
    /// Edges that do not close, and the box around them.
    open: Option<(usize, Point, Point)>,
    errors: Vec<String>,
}

/// A body turned as a part has it and not yet moved there.
struct Pose {
    min: Point,
    max: Point,
    /// Its corners near its lowest one, for what it stands on.
    low: Vec<Point>,
}

/// The turn of a part, in whole steps.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
struct Turn([i64; 9]);

impl Turn {
    fn of(at: &Matrix) -> Self {
        Self(std::array::from_fn(|i| (at.0[i / 3][i % 3] * TURNS).round() as i64))
    }

    fn matrix(self) -> Matrix {
        let mut out = Matrix::IDENTITY;
        for (i, value) in self.0.iter().enumerate() {
            out.0[i / 3][i % 3] = *value as f64 / TURNS;
        }
        out
    }
}

impl Solid {
    fn new(faces: Faces) -> (Self, Facts) {
        let Faces { mesh, strays, errors } = faces;
        let (surface, strays) = welded(&mesh, &strays);
        let open = inspect::open_edges(&surface);
        let (bodies, owner) = inspect::pieces(&surface);
        // A hollow belongs to the smallest body around it.
        let holds = |a: usize, b: usize| {
            (0..3).all(|axis| bodies[a].min[axis] <= bodies[b].min[axis] && bodies[a].max[axis] >= bodies[b].max[axis])
        };
        let home: Vec<usize> = (0..bodies.len())
            .map(|index| {
                if bodies[index].volume >= 0.0 || open.is_some() {
                    return index;
                }
                let around = (0..bodies.len()).filter(|other| bodies[*other].volume > 0.0 && holds(*other, index));
                around.min_by(|a, b| bodies[*a].volume.total_cmp(&bodies[*b].volume)).unwrap_or(index)
            })
            .collect();
        let mut faces: Vec<Vec<(Triangle, u64)>> = vec![Vec::new(); bodies.len()];
        for (index, triangle) in surface.tris.iter().enumerate() {
            let corners = triangle.map(|v| surface.verts[v as usize]);
            faces[home[owner[triangle[0] as usize]]].push((corners, strays.get(index).copied().unwrap_or(1)));
        }
        let mut points = vec![Vec::new(); bodies.len()];
        for (point, owner) in surface.verts.iter().zip(&owner).filter(|(_, owner)| **owner != usize::MAX) {
            if home[*owner] == *owner {
                points[*owner].push(*point);
            }
        }
        let hollows = |of: usize| (0..bodies.len()).filter(|i| home[*i] == of && *i != of).map(|i| bodies[i].volume).collect();
        let (mut lumps, mut facts) = (Vec::new(), Facts { open, errors, ..Facts::default() });
        for (index, (faces, points)) in faces.into_iter().zip(points).enumerate().filter(|(index, _)| home[*index] == *index) {
            facts.lumps.push(Fact {
                volume: bodies[index].volume,
                moment: bodies[index].moment,
                hollows: hollows(index),
                triangles: faces.len(),
            });
            lumps.push(Lump { skin: Skin::new(faces), points });
        }
        (Self(lumps), facts)
    }

    fn poses(&self, turn: Turn) -> Vec<Pose> {
        let turn = turn.matrix();
        let pose = |lump: &Lump| {
            let (min, max) = boxed(lump.points.iter().map(|p| turn.apply(*p)));
            let low = lump.points.iter().map(|p| turn.apply(*p)).filter(|p| p[2] < min[2] + STANDS).collect();
            Pose { min, max, low }
        };
        self.0.iter().map(pose).collect()
    }

    fn bytes(&self) -> usize {
        self.0.iter().map(|lump| lump.skin.bytes() + lump.points.len() * size_of::<Point>()).sum::<usize>()
    }
}

/// Of two bodies whose surfaces are apart: one is inside the other, or neither is.
fn is_one_inside(own: &Skin, other: &Skin, lie: &Matrix) -> bool {
    other.point().is_some_and(|p| own.holds(lie.apply(p))) || own.point().zip(lie.inverse()).is_some_and(|(p, back)| other.holds(back.apply(p)))
}

/// Whether two closed solids in one space have nothing in common: no two of their triangles meet, and no body of one is inside
/// the other. When there was no room to look, they may have. It looks only at what lies in the box of both, so it costs far less
/// than what they share. Both meshes are welded.
pub(crate) fn are_apart(one: &Mesh, other: &Mesh, stop: &Stop) -> bool {
    let ((low, high), (others_low, others_high)) = (boxed(one.verts.iter().copied()), boxed(other.verts.iter().copied()));
    // A hair wider, for what rounding did.
    let low: Point = std::array::from_fn(|axis| low[axis].max(others_low[axis]) - CONTACT);
    let high: Point = std::array::from_fn(|axis| high[axis].min(others_high[axis]) + CONTACT);
    let near = |mesh: &Mesh| -> Vec<[u32; 3]> {
        let is_near = |t: &[u32; 3]| {
            let (from, to) = boxed(t.iter().map(|v| mesh.verts[*v as usize]));
            (0..3).all(|axis| from[axis] <= high[axis] && to[axis] >= low[axis])
        };
        mesh.tris.iter().filter(|t| is_near(t)).copied().collect()
    };
    let (own, others) = (near(one), near(other));
    let skin = |mesh: &Mesh, near: &[[u32; 3]]| Skin::new(near.iter().map(|t| (t.map(|v| mesh.verts[v as usize]), 1)).collect());
    let met = walk(&skin(one, &own), &skin(other, &others), &Matrix::IDENTITY, Question::Meet, &AtomicU64::new(MOST_LOOKS), stop);
    let is_within = |point: Point| (0..3).all(|axis| low[axis] <= point[axis] && point[axis] <= high[axis]);
    let is_outside = |mesh: &Mesh, near: &[[u32; 3]], around: &Mesh| {
        // A body that reaches out of the box is not inside the other. The others are here as a whole.
        points_of_bodies(mesh, near, is_within).into_iter().all(|point| !is_wound_by(around, point))
    };
    matches!(met, Ok(Some(Nearness::Apart))) && is_outside(one, &own, other) && is_outside(other, &others, one)
}

/// A point of each group of joined triangles of which every corner is `within`.
fn points_of_bodies(mesh: &Mesh, triangles: &[[u32; 3]], within: impl Fn(Point) -> bool) -> Vec<Point> {
    let mut places: HashMap<u32, usize> = HashMap::new();
    let mut corners = Vec::new();
    for v in triangles.iter().flatten() {
        places.entry(*v).or_insert_with(|| {
            corners.push(*v);
            corners.len() - 1
        });
    }
    let mut groups = Groups::new(corners.len());
    for [a, b, c] in triangles {
        groups.join(places[a], places[b]);
        groups.join(places[b], places[c]);
    }
    let mut found: BTreeMap<usize, (Point, bool)> = BTreeMap::new();
    for (corner, group) in corners.iter().zip(groups.numbers()) {
        let point = mesh.verts[*corner as usize];
        found.entry(group).or_insert((point, true)).1 &= within(point);
    }
    found.into_values().filter(|(_, is_whole)| *is_whole).map(|(point, _)| point).collect()
}

/// Whether the surface goes round `point`. Bodies of one part may overlap, so ways out count against ways in. Three rays have
/// a vote, as in [`Skin::holds`].
fn is_wound_by(mesh: &Mesh, point: Point) -> bool {
    let wound = |ray: &Point| {
        let triangles = mesh.tris.iter().map(|t| t.map(|v| mesh.verts[v as usize]));
        triangles.map(|t| near::way_through(point, *ray, &t)).sum::<i64>() > 0
    };
    tree::RAYS.iter().filter(|ray| wound(ray)).count() >= 2
}

/// Points at the same place become one, and what has no width goes.
fn welded(mesh: &Mesh, strays: &[u64]) -> (Surface, Vec<u64>) {
    let mut known: HashMap<[i64; 3], u32> = HashMap::with_capacity(mesh.verts.len());
    let mut verts = Vec::with_capacity(mesh.verts.len());
    let same: Vec<u32> = mesh
        .verts
        .iter()
        .map(|point| {
            *known.entry(point.map(|c| (c / CONTACT).round() as i64)).or_insert_with(|| {
                verts.push(*point);
                verts.len() as u32 - 1
            })
        })
        .collect();
    let (mut tris, mut kept) = (Vec::with_capacity(mesh.tris.len()), Vec::with_capacity(strays.len()));
    for (index, t) in mesh.tris.iter().enumerate() {
        let [a, b, c] = t.map(|v| same[v as usize]);
        if a != b && b != c && a != c {
            tris.push([a, b, c]);
            kept.extend(strays.get(index));
        }
    }
    (Surface { verts, tris }, kept)
}

/// Names two bodies and how the second lies to the first.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
struct PairName(ShapeKey);

/// How one body lies to another, in whole numbers. What is looked at is this and not the numbers it came from, so what is
/// found depends on nothing but the name.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
struct Lie([i64; 12]);

/// Steps to a millimetre, and to 1 in a turn.
const PLACES: f64 = 1e6;
const TURNS: f64 = 1e10;

impl Lie {
    fn new(from: &Matrix, to: &Matrix) -> Option<Self> {
        let lie = from.inverse()?.then_inside(to);
        Some(Self(std::array::from_fn(|i| {
            (lie.0[i / 4][i % 4] * if i % 4 == 3 { PLACES } else { TURNS }).round() as i64
        })))
    }

    fn matrix(&self) -> Matrix {
        let mut out = Matrix::IDENTITY;
        for (i, value) in self.0.iter().enumerate() {
            out.0[i / 4][i % 4] = *value as f64 / if i % 4 == 3 { PLACES } else { TURNS };
        }
        out
    }
}

/// What two bodies are to each other.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Meeting {
    Apart,
    /// They touch, run into each other, or one is inside the other.
    Joined,
    /// There was no more room for looking.
    Unknown,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Question {
    /// Are they within [`crate::protocol::TOUCHING`] of each other?
    Touch(Closeness),
    /// Do their triangles meet, or is one inside the other?
    Meet,
}

struct Kept<T> {
    value: T,
    used: u64,
}

type Overlap = Option<(Option<f64>, Point, Point)>;

/// Triangles go when there is no room for them. What was found from them is small, and stays.
#[derive(Default)]
struct Memory {
    solids: HashMap<(ShapeKey, Closeness), Kept<Arc<Solid>>>,
    facts: HashMap<ShapeKey, Kept<Arc<Facts>>>,
    poses: HashMap<(ShapeKey, Turn), Kept<Arc<Vec<Pose>>>>,
    pairs: HashMap<PairName, Kept<Nearness>>,
    /// What two bodies share where they stand, if anything.
    overlaps: HashMap<PairName, Kept<Overlap>>,
    round: u64,
}

/// What is known of shapes and of pairs of them.
#[derive(Default)]
pub(crate) struct Contacts(Mutex<Memory>);

/// Checks that the triangles of a shape stay after their last use, if there is room.
const LIFETIME: u64 = 12;
/// Checks that what was found stays after its last use.
const FACT_LIFETIME: u64 = 64;
const PAIR_BYTES: usize = 64;

/// One body of the model.
struct Stood {
    pub part: usize,
    pub min: Point,
    pub max: Point,
    pub moment: Point,
    facts: Arc<Facts>,
    poses: Arc<Vec<Pose>>,
    lump: usize,
    /// Of what it is one body, and where that stands.
    key: ShapeKey,
    at: Matrix,
    shape: Arc<dyn Looked>,
}

impl Stood {
    pub fn fact(&self) -> &Fact {
        &self.facts.lumps[self.lump]
    }

    /// Its corners near its lowest one.
    pub fn low(&self) -> impl Iterator<Item = Point> + '_ {
        self.poses[self.lump].low.iter().map(|point| moved(*point, &self.at))
    }
}

fn moved(point: Point, to: &Matrix) -> Point {
    std::array::from_fn(|axis| point[axis] + to.0[axis][3])
}

/// All bodies of a model where they stand.
#[derive(Default)]
struct Stand {
    pub bodies: Vec<Stood>,
    pub open: Option<(usize, Point, Point)>,
    pub errors: Vec<String>,
}

/// A shape in another size, so that lengths in it are lengths in the model.
struct Resized {
    of: Arc<dyn Looked>,
    by: Matrix,
    key: ShapeKey,
}

impl Looked for Resized {
    fn key(&self) -> ShapeKey {
        self.key
    }

    fn faces(&self, close: Closeness, stop: &Stop) -> Result<Faces, EngineError> {
        let mut faces = self.of.faces(close, stop)?;
        faces.mesh.verts.iter_mut().for_each(|v| *v = self.by.apply(*v));
        if self.by.determinant() < 0.0 {
            faces.mesh.tris.iter_mut().for_each(|t| t.swap(1, 2));
        }
        // No length grows by more than all the numbers together.
        let most = self.by.0[..3].iter().flat_map(|row| &row[..3]).map(|v| v * v).sum::<f64>().sqrt();
        faces.strays.iter_mut().for_each(|stray| *stray = (*stray as f64 * most).ceil() as u64);
        Ok(faces)
    }
}

/// Whether it keeps every length. It may be a mirror.
fn keeps_lengths(at: &Matrix) -> bool {
    let m = &at.0;
    (0..3).all(|a| {
        (0..3).all(|b| {
            let across = (0..3).map(|row| m[row][a] * m[row][b]).sum::<f64>();
            (across - f64::from(u8::from(a == b))).abs() < 1e-9
        })
    })
}

fn in_lengths(shape: &Arc<dyn Looked>, at: &Matrix) -> (Arc<dyn Looked>, Matrix) {
    if keeps_lengths(at) {
        return (Arc::clone(shape), *at);
    }
    let (mut by, mut move_to) = (*at, Matrix::IDENTITY);
    for axis in 0..3 {
        move_to.0[axis][3] = std::mem::take(&mut by.0[axis][3]);
    }
    let mut hasher = KeyHasher::new(Identity { id: "resized", version: "1" });
    shape.key().0.hash(&mut hasher);
    by.0.iter().flatten().for_each(|v| hasher.write_u64((v + 0.0).to_bits()));
    (Arc::new(Resized { of: Arc::clone(shape), by, key: hasher.key() }), move_to)
}

fn lock<T>(of: &Mutex<T>) -> MutexGuard<'_, T> {
    of.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Contacts {
    fn solid(&self, shape: &dyn Looked, close: Closeness, stop: &Stop) -> Result<Arc<Solid>, EngineError> {
        let name = (shape.key(), close);
        {
            let mut memory = lock(&self.0);
            let round = memory.round;
            if let Some(kept) = memory.solids.get_mut(&name) {
                kept.used = round;
                return Ok(Arc::clone(&kept.value));
            }
        }
        stop.check()?;
        let (solid, facts) = Solid::new(shape.faces(close, stop)?);
        let solid = Arc::new(solid);
        let mut memory = lock(&self.0);
        let used = memory.round;
        memory.solids.insert(name, Kept { value: Arc::clone(&solid), used });
        if close == Closeness::Near {
            memory.facts.insert(name.0, Kept { value: Arc::new(facts), used });
        }
        Ok(solid)
    }

    fn facts(&self, shape: &dyn Looked, stop: &Stop) -> Result<Arc<Facts>, EngineError> {
        let known = || {
            let mut memory = lock(&self.0);
            let round = memory.round;
            memory.facts.get_mut(&shape.key()).map(|kept| {
                kept.used = round;
                Arc::clone(&kept.value)
            })
        };
        if let Some(facts) = known() {
            return Ok(facts);
        }
        self.solid(shape, Closeness::Near, stop)?;
        known().ok_or_else(|| EngineError::Internal { reason: "a shape was looked at and forgotten".to_owned() })
    }

    fn poses(&self, shape: &dyn Looked, at: &Matrix, stop: &Stop) -> Result<Arc<Vec<Pose>>, EngineError> {
        let name = (shape.key(), Turn::of(at));
        {
            let mut memory = lock(&self.0);
            let round = memory.round;
            if let Some(kept) = memory.poses.get_mut(&name) {
                kept.used = round;
                return Ok(Arc::clone(&kept.value));
            }
        }
        let poses = Arc::new(self.solid(shape, Closeness::Near, stop)?.poses(name.1));
        let mut memory = lock(&self.0);
        let used = memory.round;
        memory.poses.insert(name, Kept { value: Arc::clone(&poses), used });
        Ok(poses)
    }

    /// Looks at every shape once and says where its bodies are.
    fn stand(&self, all: &[Standing], stop: &Stop) -> Result<Stand, EngineError> {
        lock(&self.0).round += 1;
        let mut stand = Stand::default();
        for Standing { shape, at, part } in all {
            let (shape, at) = in_lengths(shape, at);
            let facts = self.facts(shape.as_ref(), stop)?;
            let poses = self.poses(shape.as_ref(), &at, stop)?;
            for error in &facts.errors {
                if !stand.errors.contains(error) {
                    stand.errors.push(error.clone());
                }
            }
            if let Some((count, min, max)) = facts.open {
                let (low, high) = boxed(corners(min, max).map(|p| at.apply(p)));
                let (sum, from, to) = stand.open.get_or_insert((0, low, high));
                *sum += count;
                for axis in 0..3 {
                    (from[axis], to[axis]) = (from[axis].min(low[axis]), to[axis].max(high[axis]));
                }
            }
            for (index, (fact, pose)) in facts.lumps.iter().zip(poses.iter()).enumerate() {
                // The middle moves with the body. A mirror turns a body inside out and its winding with it.
                let middle = at.apply(fact.moment.map(|c| c / fact.volume));
                let moment = if fact.volume == 0.0 { [0.0; 3] } else { middle.map(|c| c * fact.volume) };
                stand.bodies.push(Stood {
                    part: *part,
                    min: moved(pose.min, &at),
                    max: moved(pose.max, &at),
                    moment,
                    facts: Arc::clone(&facts),
                    poses: Arc::clone(&poses),
                    lump: index,
                    key: shape.key(),
                    at,
                    shape: Arc::clone(&shape),
                });
            }
        }
        Ok(stand)
    }

    /// The number of the group that each body is in, groups in the order of their first bodies, and how many pairs there
    /// was no room to look at. Bodies are in one group when a chain of touching bodies leads from one to the other.
    fn groups(
        &self,
        bodies: &[Stood],
        may_join: impl Fn(&Stood, &Stood) -> bool,
        stop: &Stop,
    ) -> Result<(Vec<usize>, usize), EngineError> {
        let mut groups = Groups::new(bodies.len());
        let near: Vec<_> = beside(bodies, crate::protocol::TOUCHING as f64 / 1e6)
            .into_iter()
            .filter(|(a, b)| may_join(&bodies[*a], &bodies[*b]))
            .collect();
        let left = AtomicU64::new(MOST_LOOKS);
        let mut unsure = Vec::new();
        let mut unknown = 0;
        for (pair, found) in near.iter().zip(self.ask(bodies, &near, Question::Touch(Closeness::Near), &left, stop)?) {
            match found {
                Some(Nearness::Touching) => groups.join(pair.0, pair.1),
                Some(Nearness::Unsure) => unsure.push(*pair),
                Some(Nearness::Apart) => {}
                None => unknown += 1,
            }
        }
        // Finer triangles cost most, so only what is still open gets them.
        unsure.retain(|(a, b)| !groups.are_one(*a, *b));
        for (pair, found) in unsure.iter().zip(self.ask(bodies, &unsure, Question::Touch(Closeness::Sure), &left, stop)?) {
            match found {
                Some(Nearness::Apart) => {}
                Some(_) => groups.join(pair.0, pair.1),
                None => unknown += 1,
            }
        }
        Ok((groups.numbers(), unknown))
    }

    /// Pairs of bodies that take up the same space or whose surfaces meet, and those there was no room to look at.
    fn meetings(
        &self,
        bodies: &[Stood],
        pairs: &[(usize, usize)],
        stop: &Stop,
    ) -> Result<Vec<Meeting>, EngineError> {
        let found = self.ask(bodies, pairs, Question::Meet, &AtomicU64::new(MOST_LOOKS), stop)?;
        Ok(found
            .into_iter()
            .map(|found| match found {
                None => Meeting::Unknown,
                Some(Nearness::Apart) => Meeting::Apart,
                Some(_) => Meeting::Joined,
            })
            .collect())
    }

    /// An answer for each pair, `None` where there was no room to look. Each core takes the next pair.
    fn ask(
        &self,
        bodies: &[Stood],
        pairs: &[(usize, usize)],
        question: Question,
        left: &AtomicU64,
        stop: &Stop,
    ) -> Result<Vec<Option<Nearness>>, EngineError> {
        let mut answers = vec![None; pairs.len()];
        let mut names = Vec::with_capacity(pairs.len());
        // The same two shapes in the same place to each other are asked about once.
        let mut open: HashMap<PairName, usize> = HashMap::new();
        let mut asked = Vec::new();
        {
            let mut memory = lock(&self.0);
            let round = memory.round;
            for (place, (a, b)) in pairs.iter().enumerate() {
                // One order for both, so that the pair has one name.
                let key = |i: usize| (bodies[i].key, bodies[i].lump);
                let (a, b) = if key(*b) < key(*a) { (*b, *a) } else { (*a, *b) };
                let Some(lie) = Lie::new(&bodies[a].at, &bodies[b].at) else {
                    return Err(EngineError::Internal { reason: "a part has no place".to_owned() });
                };
                let mut hasher = KeyHasher::new(Identity { id: "two bodies", version: "1" });
                (key(a), key(b), lie, question).hash(&mut hasher);
                let name = PairName(hasher.key());
                names.push(name);
                if let Some(kept) = memory.pairs.get_mut(&name) {
                    kept.used = round;
                    answers[place] = Some(kept.value);
                } else {
                    open.entry(name).or_insert_with(|| {
                        asked.push((name, a, b, lie));
                        asked.len() - 1
                    });
                }
            }
        }
        if asked.is_empty() {
            return Ok(answers);
        }
        let next = AtomicUsize::new(0);
        let threads = std::thread::available_parallelism().map_or(1, usize::from).min(asked.len());
        let work = || {
            let mut found = Vec::new();
            while let Some((name, a, b, lie)) = asked.get(next.fetch_add(1, Ordering::Relaxed)) {
                found.push((*name, self.compare(&bodies[*a], &bodies[*b], &lie.matrix(), question, left, stop)?));
            }
            Ok::<_, EngineError>(found)
        };
        let found = std::thread::scope(|scope| {
            let running: Vec<_> = (0..threads).map(|_| scope.spawn(work)).collect();
            let failed = |_| EngineError::Internal { reason: "two parts could not be compared".to_owned() };
            running.into_iter().map(|one| one.join().map_err(failed)?).collect::<Result<Vec<_>, EngineError>>()
        })?;
        let mut memory = lock(&self.0);
        let used = memory.round;
        let mut fresh = HashMap::new();
        for (name, answer) in found.into_iter().flatten() {
            fresh.insert(name, answer);
            // What was not looked at to the end is no answer, and is not kept as one.
            if let Some(value) = answer {
                memory.pairs.insert(name, Kept { value, used });
            }
        }
        for (answer, name) in answers.iter_mut().zip(&names).filter(|(answer, _)| answer.is_none()) {
            *answer = fresh.get(name).copied().flatten();
        }
        Ok(answers)
    }

    fn compare(
        &self,
        a: &Stood,
        b: &Stood,
        lie: &Matrix,
        question: Question,
        left: &AtomicU64,
        stop: &Stop,
    ) -> Result<Option<Nearness>, EngineError> {
        let near = |one: &Stood| self.solid(one.shape.as_ref(), Closeness::Near, stop);
        let (own, other) = (near(a)?, near(b)?);
        let (own, other) = (&own.0[a.lump].skin, &other.0[b.lump].skin);
        let found = match question {
            Question::Touch(Closeness::Sure) => {
                let fine = |one: &Stood| self.solid(one.shape.as_ref(), Closeness::Sure, stop);
                let (first, second) = (fine(a)?, fine(b)?);
                // Finer triangles can part a body where it is thin. All of it is looked at then.
                let own = |solid: &Solid, one: &Stood| -> Vec<usize> {
                    if solid.0.len() == one.facts.lumps.len() { vec![one.lump] } else { (0..solid.0.len()).collect() }
                };
                let mut all = Some(Nearness::Apart);
                for i in own(&first, a) {
                    for j in own(&second, b) {
                        match walk(&first.0[i].skin, &second.0[j].skin, lie, question, left, stop)? {
                            Some(Nearness::Apart) => {}
                            other => all = other,
                        }
                        if all == Some(Nearness::Touching) {
                            return Ok(all);
                        }
                    }
                }
                all
            }
            _ => walk(own, other, lie, question, left, stop)?,
        };
        if found != Some(Nearness::Apart) {
            return Ok(found);
        }
        Ok(Some(if is_one_inside(own, other, lie) { Nearness::Touching } else { Nearness::Apart }))
    }

    /// What two bodies share where they stand, from memory or from `find`.
    fn overlap(&self, a: &Stood, b: &Stood, is_close: bool, find: impl FnOnce() -> Result<Overlap, EngineError>) -> Result<Overlap, EngineError> {
        let mut hasher = KeyHasher::new(Identity { id: "two bodies in one place", version: "1" });
        for one in [a, b] {
            (one.key, one.lump).hash(&mut hasher);
            one.at.0.iter().flatten().for_each(|v| hasher.write_u64((v + 0.0).to_bits()));
        }
        is_close.hash(&mut hasher);
        let name = PairName(hasher.key());
        {
            let mut memory = lock(&self.0);
            let round = memory.round;
            if let Some(kept) = memory.overlaps.get_mut(&name) {
                kept.used = round;
                return Ok(kept.value);
            }
        }
        let value = find()?;
        let mut memory = lock(&self.0);
        let used = memory.round;
        memory.overlaps.insert(name, Kept { value, used });
        Ok(value)
    }

    /// Lets go of what no recent check used, and of the triangles used longest ago until `bytes` are left. Returns what
    /// stays.
    pub fn trim(&self, bytes: usize) -> usize {
        let mut memory = lock(&self.0);
        let (triangles, found) = (memory.round.saturating_sub(LIFETIME), memory.round.saturating_sub(FACT_LIFETIME));
        memory.solids.retain(|_, kept| kept.used >= triangles);
        memory.facts.retain(|_, kept| kept.used >= found);
        memory.poses.retain(|_, kept| kept.used >= found);
        memory.pairs.retain(|_, kept| kept.used >= found);
        memory.overlaps.retain(|_, kept| kept.used >= found);
        let low = |poses: &Arc<Vec<Pose>>| poses.iter().map(|pose| 128 + pose.low.len() * size_of::<Point>()).sum::<usize>();
        let small = (memory.pairs.len() + memory.overlaps.len()) * PAIR_BYTES
            + memory.facts.values().map(|kept| PAIR_BYTES + kept.value.lumps.len() * size_of::<Fact>()).sum::<usize>()
            + memory.poses.values().map(|kept| low(&kept.value)).sum::<usize>();
        let mut held = small + memory.solids.values().map(|kept| kept.value.bytes()).sum::<usize>();
        if held > bytes {
            let mut order: Vec<_> = memory.solids.iter().map(|(name, kept)| (kept.used, name.1 == Closeness::Near, *name)).collect();
            order.sort_unstable_by_key(|(used, is_near, _)| (*used, *is_near));
            for (_, _, name) in order {
                if held <= bytes {
                    break;
                }
                held -= memory.solids.remove(&name).map_or(0, |kept| kept.value.bytes());
            }
        }
        held
    }

    pub fn clear(&self) {
        *lock(&self.0) = Memory::default();
    }
}

fn corners(low: Point, high: Point) -> [Point; 8] {
    std::array::from_fn(|i| std::array::from_fn(|axis| if i >> axis & 1 == 0 { low[axis] } else { high[axis] }))
}

fn boxed(points: impl IntoIterator<Item = Point>) -> (Point, Point) {
    points.into_iter().fold(([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]), |(low, high), p| {
        (std::array::from_fn(|a| low[a].min(p[a])), std::array::from_fn(|a| high[a].max(p[a])))
    })
}

/// Pairs of bodies whose boxes are within `reach` millimetres, each once and in a fixed order.
fn beside(bodies: &[Stood], reach: f64) -> Vec<(usize, usize)> {
    // Finer triangles can reach a little further out than those the box is around.
    let reach = reach + 0.25;
    let (low, high) = bodies.iter().fold(([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]), |(low, high), body| {
        (std::array::from_fn(|a| low[a].min(body.min[a])), std::array::from_fn(|a| high[a].max(body.max[a])))
    });
    let along = (0..3).max_by(|a, b| (high[*a] - low[*a]).total_cmp(&(high[*b] - low[*b]))).unwrap_or(0);
    let mut order: Vec<usize> = (0..bodies.len()).collect();
    order.sort_by(|a, b| bodies[*a].min[along].total_cmp(&bodies[*b].min[along]).then(a.cmp(b)));
    let (mut open, mut pairs): (Vec<usize>, _) = (Vec::new(), Vec::new());
    for index in order {
        let body = &bodies[index];
        open.retain(|other| bodies[*other].max[along] + reach >= body.min[along]);
        let meets = |other: &&usize| {
            let other = &bodies[**other];
            (0..3).all(|a| other.min[a] <= body.max[a] + reach && body.min[a] <= other.max[a] + reach)
        };
        pairs.extend(open.iter().filter(meets).map(|other| (index.min(*other), index.max(*other))));
        open.push(index);
    }
    pairs.sort_unstable();
    pairs
}

/// Bodies that hold together.
struct Groups(Vec<usize>);

impl Groups {
    fn new(count: usize) -> Self {
        Self((0..count).collect())
    }

    fn root(&mut self, mut of: usize) -> usize {
        while self.0[of] != of {
            self.0[of] = self.0[self.0[of]];
            of = self.0[of];
        }
        of
    }

    fn join(&mut self, a: usize, b: usize) {
        let (a, b) = (self.root(a), self.root(b));
        self.0[a.max(b)] = a.min(b);
    }

    fn are_one(&mut self, a: usize, b: usize) -> bool {
        self.root(a) == self.root(b)
    }

    fn numbers(mut self) -> Vec<usize> {
        let mut numbers = HashMap::new();
        (0..self.0.len())
            .map(|index| {
                let (root, next) = (self.root(index), numbers.len());
                *numbers.entry(root).or_insert(next)
            })
            .collect()
    }
}

/// Goes down both trees at once, wherever their boxes are near. `None` when there was no more room to look.
fn walk(
    a: &Skin,
    b: &Skin,
    lie: &Matrix,
    question: Question,
    left: &AtomicU64,
    stop: &Stop,
) -> Result<Option<Nearness>, EngineError> {
    let (Some(first), Some(second)) = (a.blocks.first(), b.blocks.first()) else { return Ok(Some(Nearness::Apart)) };
    let is_touch = matches!(question, Question::Touch(_));
    let far = |x: &Block, y: &Block| if is_touch { near_reach([x.stray, y.stray]) as f64 / 1e6 } else { 0.0 };
    let turn = &lie.0;
    let apart = |x: &Block, y: &Block| {
        let middle = lie.apply(y.middle);
        let mut square = 0.0;
        for axis in 0..3 {
            let half = (0..3).map(|k| turn[axis][k].abs() * y.half[k]).sum::<f64>();
            // A hair less, for what rounding did to the boxes.
            let gap = ((middle[axis] - x.middle[axis]).abs() - x.half[axis] - half - 1e-7).max(0.0);
            square += gap * gap;
        }
        let far = far(x, y);
        square > far * far
    };
    let mut found = Nearness::Apart;
    let mut waiting = if apart(first, second) { Vec::new() } else { vec![(0u32, 0u32)] };
    let mut looks = 0u64;
    while let Some((i, j)) = waiting.pop() {
        let (x, y) = (&a.blocks[i as usize], &b.blocks[j as usize]);
        if x.count > 0 && y.count > 0 {
            looks += u64::from(x.count * y.count);
            if looks >= 1 << 12 {
                stop.check()?;
                if left.try_update(Ordering::Relaxed, Ordering::Relaxed, |left| spend(left, looks)).is_err() {
                    return Ok(None);
                }
                looks = 0;
            }
            let others = y.at as usize..(y.at + y.count) as usize;
            let moved = b.triangles[others.clone()].iter().map(|t| t.map(|p| lie.apply(p))).zip(&b.strays[others]);
            for (other, theirs) in moved {
                for (own, ours) in (x.at as usize..(x.at + x.count) as usize).map(|k| (&a.triangles[k], a.strays[k])) {
                    let far = if is_touch { near_reach([ours, *theirs]) as f64 / 1e6 } else { 0.0 };
                    let clear = |axis: usize| {
                        let [p, q, r] = own.map(|v| v[axis]);
                        let [s, t, u] = other.map(|v| v[axis]);
                        s.min(t).min(u) - p.max(q).max(r) > far || p.min(q).min(r) - s.max(t).max(u) > far
                    };
                    if (0..3).any(clear) {
                        continue;
                    }
                    let gap = near::apart(own, &other).sqrt();
                    if is_touch {
                        match nearness((gap * 1e6) as u64, [ours, *theirs]) {
                            Nearness::Touching => return Ok(Some(Nearness::Touching)),
                            Nearness::Unsure => found = Nearness::Unsure,
                            Nearness::Apart => {}
                        }
                    } else if gap <= CONTACT {
                        return Ok(Some(Nearness::Touching));
                    }
                }
            }
            continue;
        }
        // The larger box is opened, so both sides get smaller together.
        let opens_first = y.count > 0 || (x.count == 0 && x.half.iter().sum::<f64>() >= y.half.iter().sum::<f64>());
        let next = if opens_first { [(i + 1, j), (x.at, j)] } else { [(i, j + 1), (i, y.at)] };
        waiting.extend(next.into_iter().filter(|(i, j)| !apart(&a.blocks[*i as usize], &b.blocks[*j as usize])));
    }
    if looks > 0 && left.try_update(Ordering::Relaxed, Ordering::Relaxed, |left| spend(left, looks)).is_err() {
        return Ok(None);
    }
    Ok(Some(found))
}
