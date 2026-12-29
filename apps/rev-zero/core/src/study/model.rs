//! What a study looks at: one part of the model or several that touch, on one grid.

use super::keep::Namer;
use super::on_grid::{bounds, empty_places, places_on};
use super::{Study, StudyAgainst, StudyBound, StudyFault, StudyLimit, StudyName, StudyNamed, StudyPlace, StudyShape};
use crate::analysis::{Fill, Grid, Mesh, Physics, Refusal, fill, join, within};
use crate::materials::{Material, material};
use crate::protocol::StudyMet;
use crate::PartMesh;

/// A placed part of the model.
pub struct StudyBody {
    /// As the parts list or the assembly calls it.
    pub name: Option<String>,
    pub shape: StudyShape,
    /// Stands for its shape and where it is.
    pub key: StudyName,
    /// What it is made of. `None` when nobody has said.
    pub material: Option<&'static Material>,
}

impl StudyBody {
    pub fn new(name: Option<String>, mesh: &PartMesh, transform: &[f32], made_of: Option<&str>) -> Self {
        let placed: Vec<f64> = transform.iter().map(|v| f64::from(*v)).collect();
        let key = Namer::new("body").bytes(&mesh.vertices).bytes(&mesh.indices).numbers(&placed).done();
        Self { name, shape: StudyShape::new(mesh, transform), key, material: made_of.and_then(material) }
    }

    /// `/HeatSink/Chip` goes by `Chip` and by `HeatSink` too.
    fn is_called(&self, name: &str) -> bool {
        self.name.as_deref().is_some_and(|own| own == name || own.split('/').any(|piece| piece == name))
    }

    pub fn called(&self) -> &str {
        self.name.as_deref().map_or("the part", |name| name.rsplit('/').next().unwrap_or(name))
    }
}

/// The parts that a study looks at, and those round them.
pub struct StudyModel<'a> {
    pub bodies: &'a [StudyBody],
    /// Which of them the study looks at. A region of the grid is a place in this list.
    pub looked: Vec<usize>,
}

/// Parts on one grid.
pub struct StudyGridded {
    pub grid: Grid,
    pub fill: Fill,
    /// For each cube of the fill, a place in [`StudyModel::looked`].
    pub region: Vec<u8>,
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
            _ => Ok(Self { bodies, looked }),
        }
    }

    pub fn looks_at(&self) -> impl Iterator<Item = &'a StudyBody> + '_ {
        self.looked.iter().map(|i| &self.bodies[*i])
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

    /// Finds each place on the outside of all the parts together, see [`super::study_places`]. Where two of them touch is
    /// no outside. The name of one of them is all of its own outside, and the name of another part is where that touches.
    pub fn places(&self, places: &[&StudyPlace], called: &dyn Fn(usize) -> String, finest: f64) -> Result<Vec<Mesh>, StudyFault> {
        let whole = bounds(self.looks_at().flat_map(|body| &body.shape.surface.points));
        let mut all = vec![Mesh::default(); places.len()];
        for at in &self.looked {
            let body = &self.bodies[*at];
            let hidden: Vec<&StudyShape> = self.looked.iter().filter(|other| *other != at).map(|other| &self.bodies[*other].shape).collect();
            let own: Vec<u32> = (0..body.shape.surface.triangles.len() as u32).collect();
            let named = |name: &str| {
                if body.is_called(name) {
                    return Some(StudyNamed::Face(&own));
                }
                let is_here = self.looks_at().any(|other| other.is_called(name));
                let beside = || self.bodies.iter().find(|other| other.is_called(name)).map(|other| StudyNamed::Part(&other.shape));
                // Of two that are looked at, one has nothing of the other on its outside.
                if is_here { Some(StudyNamed::Face(&[])) } else { beside() }
            };
            let (found, problems) = places_on(&body.shape, whole, places, &named, &hidden, called, finest);
            if !problems.is_empty() {
                return Err(StudyFault::Problems { problems });
            }
            all.iter_mut().zip(&found).for_each(|(all, found)| add(all, found));
        }
        let problems = empty_places(places, &all, called);
        if problems.is_empty() { Ok(all) } else { Err(StudyFault::Problems { problems }) }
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
        let (fill, region) = join(&fills)?;
        Ok(StudyGridded { grid, fill, region })
    }

    /// The side in metres of the finest cubes that `bytes` are enough for.
    pub fn finest(&self, physics: Physics, bytes: u64) -> Result<f64, Refusal> {
        let mut all = Mesh::default();
        self.looks_at().for_each(|body| add(&mut all, &body.shape.surface));
        Ok(within(&all, physics, bytes, 1e-5)?.0.side)
    }
}

/// Puts a surface beside another one.
fn add(all: &mut Mesh, other: &Mesh) {
    let first = all.points.len() as u32;
    all.points.extend(&other.points);
    all.triangles.extend(other.triangles.iter().map(|t| t.map(|c| c + first)));
}

/// A limit, and whether a number keeps it that can be off by this share of itself. Without a share nobody can say.
pub fn study_against(value: f64, off: Option<f64>, limit: &StudyLimit) -> StudyAgainst {
    let by = off.map_or(f64::INFINITY, |off| value.abs() * off);
    let met = match limit.bound {
        _ if !(by.is_finite() && value.is_finite()) => StudyMet::TooClose,
        StudyBound::Below if value + by <= limit.value => StudyMet::Yes,
        StudyBound::Above if value - by >= limit.value => StudyMet::Yes,
        StudyBound::Below if value - by > limit.value => StudyMet::No,
        StudyBound::Above if value + by < limit.value => StudyMet::No,
        _ => StudyMet::TooClose,
    };
    StudyAgainst { bound: limit.bound, value: limit.value, met }
}

/// Why the engine gave no answer, in a sentence for people.
pub fn study_refused(refusal: &Refusal) -> StudyFault {
    StudyFault::one(match refusal {
        Refusal::Empty => "The part is too thin for this grid. Leave “grid” out, or make it finer.".into(),
        Refusal::TooLarge => "The grid is too fine for the memory there is. Leave “grid” out, or make it coarser.".into(),
        Refusal::Open => "The part's surface has a hole, so it has no inside.".into(),
        Refusal::Outside => "A place lies outside the part.".into(),
        Refusal::Loose(at) => {
            let [x, y, z] = at.map(|v| (v * 1e4).round() / 10.0);
            format!("Nothing holds the piece at {x}, {y}, {z} mm.")
        }
        Refusal::Stopped => "Stopped.".into(),
        Refusal::Unusable(what) => format!("The engine cannot use {what}."),
        Refusal::NotSettled(_) => "The sum did not settle, so there is no answer.".into(),
        Refusal::Runner(why) => format!("The engine failed: {why}."),
    })
}
