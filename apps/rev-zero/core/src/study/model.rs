//! What a study looks at: one part of the model or several that touch, on one grid.
//!
//! Nothing here decides: it adds up what each cube is made of. How cubes are shared and numbered is in [`rules`], and whether a limit is
//! kept is in `protocol/limits.rs`.

use std::cell::OnceCell;
use std::collections::{BTreeMap, HashMap};

use openrscad_geom::Kernel as _;

use super::keep::Namer;
use super::on_grid::{bounds, empty_places, places_on, study_surface};
use super::rules::{self, BLENDS};
use super::{Study, StudyAgainst, StudyBound, StudyFault, StudyLimit, StudyName, StudyNamed, StudyPlace, StudyRange, StudyShape, StudySurfaceCut};
use crate::analysis::{Fill, Grid, Mesh, Physics, Refusal, fill, join, within};
use crate::kernel::Stop;
use crate::materials::{Fluid, Material, fluid, material};
use crate::memo::Memo;
use crate::protocol::{LimitSide, met, reach};
use crate::{PartMesh, fine_mesh};

/// A placed part of the model.
pub struct StudyBody {
    /// As the parts list or the assembly calls it.
    pub name: Option<String>,
    pub shape: StudyShape,
    /// Stands for its shape and where it is.
    pub key: StudyName,
    /// What it is made of. `None` when nobody has said.
    pub material: Option<&'static Material>,
    /// What it is when it is no solid part, such as the tea in a mug.
    pub fluid: Option<&'static Fluid>,
    mesh: PartMesh,
    transform: Vec<f32>,
}

impl StudyBody {
    pub fn new(name: Option<String>, mesh: PartMesh, transform: Vec<f32>, made_of: Option<&str>) -> Self {
        let placed: Vec<f64> = transform.iter().map(|v| f64::from(*v)).collect();
        let key = Namer::new("body").bytes(&mesh.vertices).bytes(&mesh.indices).numbers(&placed).done();
        Self { name, shape: StudyShape::new(&mesh, &transform), key, material: made_of.and_then(material), fluid: made_of.and_then(fluid), mesh, transform }
    }

    /// In the place of a part that a study does not see.
    pub(super) fn nothing() -> Self {
        let mesh = PartMesh { vertices: vec![], indices: vec![], edges: vec![], triangle_count: 0 };
        Self { name: None, shape: StudyShape::default(), key: [0; 16], material: None, fluid: None, mesh, transform: vec![] }
    }

    pub(super) fn is_nothing(&self) -> bool {
        self.key == [0; 16]
    }

    /// The points that a field has values for, with no side of a triangle longer than `longest` millimetres.
    pub fn drawn(&self, longest: f64) -> StudyShape {
        StudyShape::new(&fine_mesh(&self.mesh, longest), &self.transform)
    }

    /// How many points it is drawn with.
    pub(super) fn points(&self) -> usize {
        self.mesh.vertices.len() / 24
    }

    /// `/HeatSink/Chip` goes by `Chip` and by `HeatSink` too.
    fn is_called(&self, name: &str) -> bool {
        is_called(self.name.as_deref(), name)
    }

    pub fn called(&self) -> &str {
        self.name.as_deref().map_or("the part", |name| name.rsplit('/').next().unwrap_or(name))
    }
}

pub(super) fn is_called(own: Option<&str>, name: &str) -> bool {
    own.is_some_and(|own| own == name || own.split('/').any(|piece| piece == name))
}

/// The parts that a study looks at, and those round them.
pub struct StudyModel<'a> {
    pub bodies: &'a [StudyBody],
    /// Which of them the study looks at.
    pub looked: Vec<usize>,
    joined: OnceCell<Option<StudyBody>>,
}

/// Parts on one grid.
pub struct StudyGridded {
    pub grid: Grid,
    pub fill: Fill,
    /// For each cube of the fill, a place in `made_of`.
    pub region: Vec<u8>,
    /// Places in [`StudyModel::looked`], each with its share of the cube. First each part alone, then what a cube is made
    /// of where two parts meet in it.
    pub made_of: Vec<Vec<(usize, f64)>>,
}

impl<'a> StudyModel<'a> {
    pub fn new(bodies: &'a [StudyBody], study: &Study) -> Result<Self, StudyFault> {
        let looked: Vec<usize> = match &study.of {
            None => (0..bodies.len()).collect(),
            Some(name) => bodies.iter().enumerate().filter(|(_, body)| body.is_called(name)).map(|(i, _)| i).collect(),
        };
        match (&study.of, looked.len()) {
            (Some(name), 0) => Err(StudyFault::one(format!("The model has no part called “{name}”."))),
            (_, 0) => Err(StudyFault::one("The model has no parts.")),
            (_, many) if many > 256 => Err(StudyFault::one(format!("{many} parts at once are more than the 256 a study can look at. Name one with “of”."))),
            _ => Ok(Self { bodies, looked, joined: OnceCell::new() }),
        }
    }

    pub fn looks_at(&self) -> impl Iterator<Item = &'a StudyBody> + '_ {
        self.looked.iter().map(|i| &self.bodies[*i])
    }

    /// The same bodies, of which only these are looked at.
    pub(super) fn only(&self, looked: Vec<usize>) -> Self {
        Self { bodies: self.bodies, looked, joined: OnceCell::new() }
    }

    /// The one part that a study of a solid looks at. A part can be drawn as several pieces, such as those that an OpenSCAD
    /// file unites. They are joined here, because where two of them overlap there is material once.
    pub fn single(&self) -> Result<&StudyBody, StudyFault> {
        if let [one] = self.looked[..] {
            return Ok(&self.bodies[one]);
        }
        let first = &self.bodies[self.looked[0]];
        if self.looks_at().any(|body| body.name != first.name) {
            return Err(StudyFault::one("This is worked out for one part at a time. Name it with “of”."));
        }
        if self.looks_at().any(|body| body.material.map(|m| m.id) != first.material.map(|m| m.id)) {
            return Err(StudyFault::one(format!("The pieces of {} are made of different materials, and this is worked out for one.", first.called())));
        }
        let joined = self.joined.get_or_init(|| joined(self.looks_at(), first));
        joined.as_ref().ok_or_else(|| StudyFault::one(format!("The pieces of {} cannot be joined to one.", first.called())))
    }

    /// Whether a place is a part that the study looks at, or all of them, and so stands for what is inside as well.
    pub fn whole(&self, place: &StudyPlace) -> Option<Vec<usize>> {
        let found: Vec<usize> = match place {
            StudyPlace::All => (0..self.looked.len()).collect(),
            StudyPlace::Named { name } => (0..self.looked.len()).filter(|at| self.bodies[self.looked[*at]].is_called(name)).collect(),
            _ => vec![],
        };
        (!found.is_empty()).then_some(found)
    }

    /// Stands for the shapes, where they are and what they are called.
    pub fn name(&self) -> StudyName {
        self.looks_at().fold(Namer::new("bodies").count(self.looked.len()), |namer, body| namer.name(&body.key).maybe(body.name.as_deref(), Namer::text)).done()
    }

    /// What decides where a place is and is in no other name: the shapes of the parts of that name.
    pub fn found(&self, place: &StudyPlace) -> Option<StudyName> {
        let StudyPlace::Named { name } = place else { return None };
        let named = self.bodies.iter().enumerate().filter(|(_, body)| body.is_called(name));
        Some(named.fold(Namer::new("place"), |namer, (i, body)| namer.count(usize::from(self.looked.contains(&i))).name(&body.key)).done())
    }

    /// Finds each place on the outside of all the parts together, see [`super::study_places`]. Where two of them touch,
    /// or one lies inside another, is no outside. The name of one of them is all of its own outside, and the name of another part is where that touches.
    pub fn places(&self, places: &[&StudyPlace], called: &dyn Fn(usize) -> String, finest: f64) -> Result<Vec<Mesh>, StudyFault> {
        let whole = bounds(self.looks_at().flat_map(|body| &body.shape.surface.points));
        let others = self.others(places);
        let mut all = vec![Mesh::default(); places.len()];
        for at in &self.looked {
            let body = &self.bodies[*at];
            let hidden: Vec<(&StudyShape, bool)> = self.looked.iter().filter(|other| *other != at).map(|other| (&self.bodies[*other].shape, other < at)).collect();
            let own: Vec<u32> = (0..body.shape.surface.triangles.len() as u32).collect();
            let named = |name: &str| {
                if body.is_called(name) {
                    return Some(StudyNamed::Face(&own));
                }
                let is_here = self.looks_at().any(|other| other.is_called(name));
                let beside = || others.get(name).map(StudyNamed::Part);
                // Of two that are looked at, one has nothing of the other on its outside.
                if is_here { Some(StudyNamed::Face(&[])) } else { beside() }
            };
            let (cut, problems) = places_on(&body.shape, whole, places, &named, &hidden, called, finest);
            if !problems.is_empty() {
                return Err(StudyFault::Problems { problems });
            }
            all.iter_mut().zip(&cut.places(places.len())).for_each(|(all, found)| add(all, found));
        }
        let problems = empty_places(places, &all, called);
        if problems.is_empty() { Ok(all) } else { Err(StudyFault::Problems { problems }) }
    }

    /// The parts that places name, each with all the pieces that it is drawn as.
    fn others(&self, places: &[&StudyPlace]) -> BTreeMap<String, StudyShape> {
        let mut others = BTreeMap::new();
        for place in places {
            let StudyPlace::Named { name } = place else { continue };
            let mut pieces = self.bodies.iter().filter(|body| body.is_called(name)).peekable();
            if pieces.peek().is_some() {
                let mut all = StudyShape::default();
                pieces.for_each(|piece| {
                    add(&mut all.surface, &piece.shape.surface);
                    all.facing.extend(&piece.shape.facing);
                });
                others.insert(name.clone(), all);
            }
        }
        others
    }

    /// The same for a study of a single part, as one surface that says of each triangle which places take it.
    pub fn surface(&self, places: &[&StudyPlace], called: &dyn Fn(usize) -> String, finest: f64) -> Result<StudySurfaceCut, StudyFault> {
        let body = self.single()?;
        let own: Vec<u32> = (0..body.shape.surface.triangles.len() as u32).collect();
        let others = self.others(places);
        let named = |name: &str| if body.is_called(name) { Some(StudyNamed::Face(&own)) } else { others.get(name).map(StudyNamed::Part) };
        study_surface(&body.shape, places, &named, called, finest)
    }

    /// Lays the parts on a grid with cubes of `side` metres.
    pub fn on_grid(&self, side: f64) -> Result<StudyGridded, Refusal> {
        let [low, high] = bounds(self.looks_at().flat_map(|body| &body.shape.surface.points));
        let grid = Grid::round(low, high, side)?;
        let fills = self
            .looks_at()
            .map(|body| match fill(&body.shape.surface, &grid) {
                // Too thin for a coarse grid. A finer one shows it.
                Err(Refusal::Empty) => Ok(Fill::default()),
                other => other,
            })
            .collect::<Result<Vec<_>, _>>()?;
        let (fill, mut region) = join(&fills)?;
        let mut made_of: Vec<Vec<(usize, f64)>> = (0..self.looked.len()).map(|part| vec![(part, 1.0)]).collect();
        // A cube counts as the part it has most of, and a thin layer between two others would be up to half a cube too thick.
        let mut shares: BTreeMap<u32, Vec<(usize, f64)>> = BTreeMap::new();
        for (part, fill) in fills.iter().enumerate().filter(|_| fills.len() > 1) {
            for (cube, full) in fill.cubes.iter().zip(&fill.full) {
                shares.entry(*cube).or_default().push((part, f64::from(*full)));
            }
        }
        let mut blends: BTreeMap<(usize, usize, usize), u8> = BTreeMap::new();
        for (cube, mut parts) in shares.into_iter().filter(|(_, parts)| parts.len() > 1) {
            parts.sort_by(|a, b| b.1.total_cmp(&a.1));
            let [(one, much), (other, less), ..] = parts[..] else { continue };
            let step = rules::blend(much, less);
            let Ok(at) = fill.cubes.binary_search(&cube) else { continue };
            if step == 0 {
                continue;
            }
            let number = match blends.get(&(one, other, step)) {
                Some(number) => *number,
                None => {
                    // There can be more kinds than numbers. The part that it has most of will do for the rest.
                    let Some(number) = rules::next_kind(made_of.len()) else { continue };
                    let share = step as f64 / BLENDS as f64;
                    made_of.push(vec![(one, 1.0 - share), (other, share)]);
                    blends.insert((one, other, step), number);
                    number
                }
            };
            region[at] = number;
        }
        Ok(StudyGridded { grid, fill, region, made_of })
    }

    /// The side in metres of the finest cubes that `bytes` are enough for.
    pub fn finest(&self, physics: Physics, bytes: u64) -> Result<f64, Refusal> {
        let mut all = Mesh::default();
        self.looks_at().for_each(|body| add(&mut all, &body.shape.surface));
        Ok(within(&all, physics, bytes, 1e-5)?.0.side)
    }
}

/// Pieces as one solid, in the place where they are. `None` when one of them does not close.
fn joined<'a>(pieces: impl Iterator<Item = &'a StudyBody>, first: &StudyBody) -> Option<StudyBody> {
    let meshes = pieces.map(|piece| {
        // A drawing has a point once for each face that meets there.
        let mut known: HashMap<[u64; 3], u32> = HashMap::new();
        let mut verts = vec![];
        let points: Vec<u32> = piece.shape.surface.points.iter().map(|at| *known.entry(at.map(f64::to_bits)).or_insert_with(|| {
            verts.push(at.map(|v| v * 1e3));
            verts.len() as u32 - 1
        })).collect();
        let tris = piece.shape.surface.triangles.iter().map(|t| t.map(|c| points[c as usize]));
        openrscad_geom::Mesh { tris: tris.filter(|[a, b, c]| a != b && b != c && c != a).collect(), verts }
    });
    let whole = Memo::default().until(&Stop::default()).union(meshes.collect()).ok()?;
    let mesh = PartMesh::new(&whole, crate::mesh::CREASE_COSINE);
    Some(StudyBody::new(first.name.clone(), mesh, vec![], first.material.map(|material| material.id)))
}

/// Puts a surface beside another one.
pub(super) fn add(all: &mut Mesh, other: &Mesh) {
    let first = all.points.len() as u32;
    all.points.extend(&other.points);
    all.triangles.extend(other.triangles.iter().map(|t| t.map(|c| c + first)));
}

/// Between which two numbers the truth is, when `value` is off by the share `off` at most.
pub fn study_sure(value: f64, off: Option<f64>) -> Option<StudyRange> {
    let (lowest, highest) = reach(value, value.abs() * off.filter(|off| *off >= 0.0)?);
    Some(StudyRange { lowest, highest })
}

/// A limit, and whether a number keeps it that can be off by this share of itself. Without a share nobody can say.
pub fn study_against(value: f64, off: Option<f64>, limit: &StudyLimit) -> StudyAgainst {
    let side = match limit.bound {
        StudyBound::Above => LimitSide::Above,
        StudyBound::Below => LimitSide::Below,
    };
    StudyAgainst { bound: limit.bound, value: limit.value, met: met(value, off, side, limit.value) }
}

/// Why the engine gave no answer, in a sentence for people.
pub fn study_refused(refusal: &Refusal) -> StudyFault {
    let place = |at: [f64; 3]| {
        let [x, y, z] = at.map(|v| (v * 1e4).round() / 10.0);
        format!("{x}, {y}, {z} mm")
    };
    StudyFault::one(match refusal {
        Refusal::Empty => "The part is too thin for this grid. Leave “grid” out, or make it finer.".into(),
        Refusal::TooLarge => "The grid is too fine for the memory there is. Leave “grid” out, or make it coarser.".into(),
        Refusal::Open => "The part's surface has a hole, so it has no inside.".into(),
        Refusal::Outside => "A place lies outside the part.".into(),
        Refusal::Loose(at) => format!("Nothing holds the piece at {}.", place(*at)),
        Refusal::TooFast => "The flow is so fast that it would squeeze the air, which this cannot work out.".into(),
        Refusal::Blocked => "Nothing can flow, because the way between the openings is closed.".into(),
        Refusal::Leaks(at) => format!("The flow gets out at {}, where the study names no opening.", place(*at)),
        Refusal::Thin => "A wall is thinner than the cubes of this grid. Leave “grid” out, or make it finer.".into(),
        Refusal::Stopped => "Stopped.".into(),
        Refusal::Unusable(what) => format!("The engine cannot use {what}."),
        Refusal::NotSettled(_) => "The sum did not settle, so there is no answer.".into(),
        Refusal::Runner(why) => format!("The engine failed: {why}."),
    })
}
