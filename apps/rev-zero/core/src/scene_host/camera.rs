//! An agent's camera on the scene: it reads one version, with what the agent means to propose laid over it, and says
//! where things are and where another can stand.
//!
//! A new thing is built and measured here before anybody sees it. So it can land in its place, in one change.

use std::sync::Arc;

use super::*;
use crate::matrix::Matrix;
use crate::parts::DisplayMode;
use crate::protocol::{ChangeFate, Wholeness, change_fate, wholeness};
use crate::scene_draw::stands;
use crate::scene_view::Drawing;

/// A box along the scene's axes, in millimetres.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct SceneBox {
    pub min: Vec<f64>,
    pub max: Vec<f64>,
}

/// Where an item is.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct SceneLandmark {
    pub item: String,
    /// `None` when nothing of it is solid, or it has no shape.
    pub solid: Option<SceneBox>,
    /// Why it has no shape.
    pub trouble: Option<String>,
    /// What is wrong with the shape that it has, such as a part that could not be made.
    pub wrong: Vec<String>,
}

/// One part of a version, for whoever moves it about without changing anything, such as a trial of how it falls.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct TrialPart {
    /// The thing it is of.
    pub item: String,
    pub name: Option<String>,
    /// Which of the drawing's instances it is.
    pub index: u32,
    /// Its shape, as [`SceneHost::take_mesh`] gives it: in millimetres and in the part's own space.
    pub mesh_key: u64,
    /// Where it stands in the scene, in millimetres with Z up: three rows of four numbers.
    pub place: Vec<f64>,
    /// Its prim in the stage that [`SceneHost::live_layer`] writes of the same version, or in the project's own file when
    /// that writes none. Several parts have the same one when its model makes several shapes. `None` when it has none.
    pub prim: Option<String>,
}

/// The sides are the scene's, however an item was turned: +X runs right and +Y runs away.
#[derive(uniffi::Enum, Clone, Copy, Debug, PartialEq, Eq)]
pub enum SceneSide {
    Left,
    Right,
    Front,
    Behind,
    Top,
}

/// Where a thing can stand beside another.
#[derive(uniffi::Enum, Clone, Debug, PartialEq)]
pub enum SceneSpot {
    /// The place to propose, and what it was worked out from. Of `unseen`, by the names that people know them by, nobody
    /// can say where they are, because they have no shape.
    Here { rows: Vec<f64>, read: Vec<SceneThing>, unseen: Vec<String> },
    /// This item is in the way. The room would have to be longer by this much, in millimetres.
    TooNarrow { item: String, lacks: f64 },
    /// The item has no box, because nothing of it is solid or for the trouble it has.
    NoBox { item: String, trouble: Option<String> },
    NoSuchItem { item: String },
    /// Something is still being built.
    NotYet,
}

/// What one camera reads.
pub(super) struct Camera {
    pub(super) page: Arc<Page>,
    /// The version that something was laid over.
    base: Version,
    /// What was laid over the version.
    laid: Vec<Register>,
}

const MICROMETRES: f64 = 1000.0;
/// A thousand kilometres. What is farther away than that is no place.
const FAR: f64 = 1e9;

struct Placed {
    drawing: Drawing,
    stands: Matrix,
    solid: Option<([f64; 3], [f64; 3])>,
    wrong: Vec<String>,
}

impl Placed {
    /// Whether nobody can say all of where it stands, because it has no shape or a part of it has none.
    fn lacks(&self) -> bool {
        let model = self.drawing.draws.as_ref().and_then(|looked| looked.look.model.as_ref().ok());
        self.drawing.trouble.is_some() || model.is_some_and(|model| !model.errors.is_empty())
    }

    fn landmark(&self) -> Option<SceneBox> {
        self.solid.map(|(min, max)| SceneBox { min: min.to_vec(), max: max.to_vec() })
    }

    /// Its box in whole micrometres. Each end is rounded to the nearest, so that things which touch are not taken to be in
    /// each other for the last digit of a number.
    fn box_of(&self) -> Option<Solid> {
        let (min, max) = self.solid?;
        if min.iter().chain(&max).any(|end| end.abs() > FAR) {
            return None;
        }
        let low = min.map(|end| (end * MICROMETRES).round() as i64);
        Some(Solid { low, high: max.map(|end| (end * MICROMETRES).round() as i64) })
    }
}

impl Owner {
    /// A version as it is recorded, with something laid over it that is recorded nowhere. `None` when there is no such
    /// version, or when that could not be proposed.
    pub(super) fn laid_over(&self, version: &str, laid: SceneChange) -> Option<Page> {
        let base = unhex(version).filter(|base| self.log.event(*base).is_some())?;
        let (writes, contents) = writes(laid)?;
        if !writes.iter().all(|(register, value)| register.takes(value.as_ref())) {
            return None;
        }
        let registers = self.log.set_in(Some(base)).into_iter();
        let recorded = registers.filter_map(|register| {
            let value = self.log.read_at(Some(base), &register)?;
            Some((register, value))
        });
        let recorded = Arc::new(recorded.collect());
        Some(Page { recorded, hand: writes, contents: self.log.contents().with(contents) })
    }

    fn placed(&self, name: SurfaceName) -> Vec<Placed> {
        let place = |drawing: Drawing| {
            let model = drawing.draws.as_ref().and_then(|looked| looked.look.model.as_ref().ok());
            let at = model.map_or(Matrix::IDENTITY, |model| stands(&drawing, model));
            let mut solid = None;
            let mut wrong = model.map(|model| model.errors.clone()).unwrap_or_default();
            let mut told = BTreeSet::new();
            for part in model.iter().flat_map(|model| &model.parts) {
                if let Some(shape) = self.view.measured(name, part.shape) {
                    // A faint one only shows what is around the model.
                    if part.mode != DisplayMode::Background {
                        shape.grow(&mut solid, &at.then_inside(&part.place));
                    }
                    if told.insert(part.shape) {
                        wrong.extend_from_slice(shape.errors());
                    }
                }
            }
            Placed { drawing, stands: at, solid, wrong }
        };
        self.view.drawings(name).into_iter().map(place).collect()
    }

    /// How every item stands that the camera reads. `None` while something of it is still being built.
    fn standing(&self, name: SurfaceName) -> Option<Vec<(Item, Wholeness, Option<Trouble>, Vec<String>)>> {
        self.view.is_settled(name).then(|| {
            let how = |placed: Placed| {
                let trouble = placed.drawing.trouble;
                (placed.drawing.item, wholeness(trouble.is_some(), placed.solid.is_some()), trouble, placed.wrong)
            };
            self.placed(name).into_iter().map(how).collect()
        })
    }

    /// What an item's box was worked out from, without what the camera laid over the version.
    fn behind(&self, camera: &Camera, placed: &Placed, read: &mut Vec<Register>) {
        let item = placed.drawing.item;
        let under = placed.drawing.draws.iter().flat_map(|looked| &looked.under).map(|(register, _)| register.clone());
        for register in under.chain([Register::Property { item, property: Property::Place }]) {
            if !camera.laid.contains(&register) && !read.contains(&register) {
                read.push(register);
            }
        }
    }
}

/// In the order in which [`crate::scene_draw::compose`] draws them. `None` when a shape is not there.
fn pieces(drawings: &[Drawing], card: &HashMap<ShapeKey, Arc<CardShape>>) -> Option<Vec<(Item, TrialPart)>> {
    let mut pieces = Vec::new();
    for drawing in drawings {
        let model = drawing.draws.as_ref().and_then(|looked| looked.look.model.as_ref().ok())?;
        let at = stands(drawing, model);
        for part in &model.parts {
            let place = at.then_inside(&part.place).0[..3].concat();
            for region in 0..card.get(&part.shape)?.regions() {
                let piece = TrialPart {
                    item: item_text(drawing.item),
                    name: part.name.as_deref().map(str::to_owned),
                    index: pieces.len() as u32,
                    mesh_key: part.shape.mesh_key(region),
                    place: place.clone(),
                    prim: None,
                };
                pieces.push((drawing.item, piece));
            }
        }
    }
    Some(pieces)
}

impl SceneHost {
    /// Whether an agent's change may land in `view`, going by a camera that read the newest version with the change laid over
    /// it, and by one that read that version as it is. `None` when it may. A camera that is missing, that is not done, or
    /// that read something else says nothing.
    pub(super) fn withheld(&self, owner: &Owner, view: View, writes: &[(Register, Option<Value>)], tested: SceneTest) -> Option<SceneAnswer> {
        // Where a thing stands decides nothing about its shape, and it is known only once the camera was asked for it.
        let shapes = |(register, _): &&(Register, Option<Value>)| !matches!(register, Register::Property { property: Property::Place, .. });
        let newest = owner.newest(view);
        let read = |name: Option<u32>, laid: &[(Register, Option<Value>)]| {
            let camera = owner.cameras.get(&name?)?;
            let (one, other) = (camera.page.hand.iter().filter(shapes), laid.iter().filter(shapes));
            (camera.base == newest && one.eq(other)).then(|| owner.standing(name?).map(|items| (camera, items)))?
        };
        let after = read(tested.after, writes);
        let before = read(tested.before, &[]).map(|(_, items)| items);
        let Some((camera, after)) = after else { return Some(SceneAnswer::Untested) };
        for (item, stands, trouble, wrong) in after {
            // Of a thing that is not there yet nothing can be lost.
            let stood = match &before {
                Some(before) => Some(before.iter().find(|(there, ..)| *there == item).map_or(Wholeness::Nothing, |(_, stood, ..)| *stood)),
                None => None,
            };
            match change_fate(stood, stands) {
                ChangeFate::Lands => {}
                ChangeFate::Untested => return Some(SceneAnswer::Untested),
                ChangeFate::Worse => {
                    let why = trouble.map(|trouble| self.trouble(owner, &camera.page, item, trouble).unwrap_or_else(|| UNSAID.to_owned()));
                    let why = why.or_else(|| (!wrong.is_empty()).then(|| wrong.join("\n")));
                    return Some(SceneAnswer::Worse { item: item_text(item), why });
                }
            }
        }
        None
    }

    fn camera(&self, name: u32, version: &str, laid: SceneChange, kind: Kind) -> bool {
        let mut owner = self.owner();
        if owner.is_taken(name) {
            return false;
        }
        let Some(page) = owner.laid_over(version, laid).map(Arc::new) else { return false };
        let base = unhex(version);
        let laid = page.hand.iter().map(|(register, _)| register.clone()).collect();
        owner.cameras.insert(name, Camera { page: Arc::clone(&page), base, laid });
        let items = items(&page.registers());
        let work = owner.view.make(name, kind, page, items);
        owner.went_on(work);
        true
    }
}

#[uniffi::export]
impl SceneHost {
    /// Makes a camera that takes no picture. It reads `version` with `laid` over it, which is recorded nowhere, and it
    /// stays until [`SceneHost::close_camera`]. `name` is no surface's. `false` when there is no such version, or when
    /// what is laid over it could not be proposed.
    pub fn open_camera(&self, name: u32, version: String, laid: SceneChange) -> bool {
        self.camera(name, &version, laid, Kind::Measure)
    }

    /// Makes a camera for a picture of `version`, exactly as it is recorded. Nothing that happens to the scene meanwhile
    /// changes what it shows. Fetch its [`SceneHost::draw`] once that is settled: a thing without a shape is left out and
    /// named among the troubles. It stays until [`SceneHost::close_camera`]. `false` when there is no such version.
    pub fn open_picture(&self, name: u32, version: String) -> bool {
        let nothing = SceneChange { files: Vec::new(), start: None, values: Vec::new(), items: Vec::new() };
        self.camera(name, &version, nothing, Kind::Camera)
    }

    pub fn close_camera(&self, name: u32) {
        let mut owner = self.owner();
        if owner.cameras.remove(&name).is_some() {
            owner.drew.remove(&name);
            owner.told.retain(|(surface, _), _| *surface != name);
            let work = owner.view.close(name);
            owner.went_on(work);
        }
    }

    /// Where every item is that the camera reads, or `None` while something of it is still being built.
    pub fn landmarks(&self, name: u32) -> Option<Vec<SceneLandmark>> {
        let owner = self.owner();
        let camera = owner.cameras.get(&name)?;
        if !owner.view.is_settled(name) {
            return None;
        }
        let landmark = |placed: Placed| SceneLandmark {
            item: item_text(placed.drawing.item),
            solid: placed.landmark(),
            wrong: placed.wrong.clone(),
            trouble: placed.drawing.trouble.map(|trouble| self.trouble(&owner, &camera.page, placed.drawing.item, trouble).unwrap_or_else(|| UNSAID.to_owned())),
        };
        Some(owner.placed(name).into_iter().map(landmark).collect())
    }

    /// Every part that [`SceneHost::open_picture`] draws under this name, in the order of its drawing. `None` while something
    /// is still being built, and also when a thing has no shape of its own: to try a scene without it would say nothing.
    pub fn trial_parts(&self, name: u32) -> Option<Vec<TrialPart>> {
        let (page, items, mut parts) = {
            let owner = self.owner();
            let camera = owner.cameras.get(&name).filter(|_| owner.view.is_settled(name))?;
            let drawings = owner.view.drawings(name);
            if drawings.iter().any(|drawing| drawing.trouble.is_some()) {
                return None;
            }
            (Arc::clone(&camera.page), drawings.iter().map(|drawing| drawing.item).collect::<Vec<_>>(), pieces(&drawings, &owner.card)?)
        };
        // To read a stage takes a while, so nobody waits for it at the scene's door.
        let prims = self.engine.prims(&(Arc::clone(&page) as Arc<dyn Reading>), &items, is_as_its_file(&page, &items));
        for (item, part) in &mut parts {
            part.prim = prims.get(item).and_then(|prims| prims.of(part.name.as_deref()));
        }
        Some(parts.into_iter().map(|(_, part)| part).collect())
    }

    /// Where `item` can stand at a side of `beside`, with a gap in millimetres between their boxes. It keeps the way it is
    /// turned. Everything is as the camera reads it, so what was laid over the version has to be proposed with the place.
    pub fn spot(&self, name: u32, item: String, beside: String, side: SceneSide, gap: f64) -> SceneSpot {
        let owner = self.owner();
        let Some(camera) = owner.cameras.get(&name) else { return SceneSpot::NotYet };
        if !owner.view.is_settled(name) {
            return SceneSpot::NotYet;
        }
        let all = owner.placed(name);
        let find = |text: &str| all.iter().find(|placed| Some(placed.drawing.item) == item_of(text));
        let (Some(thing), Some(other)) = (find(&item), find(&beside)) else {
            let missing = if find(&item).is_none() { item } else { beside };
            return SceneSpot::NoSuchItem { item: missing };
        };
        if item == beside {
            return SceneSpot::NoSuchItem { item: beside };
        }
        let no_box = |placed: &Placed| {
            let trouble = placed.drawing.trouble;
            let trouble = trouble.map(|trouble| self.trouble(&owner, &camera.page, placed.drawing.item, trouble).unwrap_or_else(|| UNSAID.to_owned()));
            SceneSpot::NoBox { item: item_text(placed.drawing.item), trouble }
        };
        let Some(thing_box) = thing.box_of() else { return no_box(thing) };
        let Some(other_box) = other.box_of() else { return no_box(other) };
        let rest: Vec<(&Placed, Solid)> = all
            .iter()
            .filter(|placed| ![thing.drawing.item, other.drawing.item].contains(&placed.drawing.item))
            .filter_map(|placed| Some((placed, placed.box_of()?)))
            .collect();
        let side = match side {
            SceneSide::Left => Side::Left,
            SceneSide::Right => Side::Right,
            SceneSide::Front => Side::Front,
            SceneSide::Behind => Side::Behind,
            SceneSide::Top => Side::Top,
        };
        let room = free(&other_box, &thing_box, side, &rest.iter().map(|(_, solid)| *solid).collect());
        let ends = room.end.and_then(|(_, place)| rest.get(place)).map(|(placed, _)| *placed);
        // A negative gap is none, and one that is no number too.
        let gap = (gap.clamp(0.0, FAR) * MICROMETRES).round() as i64;
        match stand(&room, gap) {
            Err(lacks) => {
                let item = ends.map(|placed| item_text(placed.drawing.item)).unwrap_or_default();
                SceneSpot::TooNarrow { item, lacks: lacks as f64 / MICROMETRES }
            }
            Ok(solid) => {
                let mut rows = thing.stands.0;
                for (axis, row) in rows.iter_mut().take(3).enumerate() {
                    row[3] += (solid.low[axis] - thing_box.low[axis]) as f64 / MICROMETRES;
                }
                let mut read = vec![Register::Items];
                for placed in [thing, other].into_iter().chain(ends) {
                    owner.behind(camera, placed, &mut read);
                }
                let unseen = all.iter().filter(|placed| placed.drawing.item != thing.drawing.item && placed.lacks());
                let unseen = unseen.map(|placed| owner.called(&camera.page, placed.drawing.item)).collect();
                SceneSpot::Here { rows: rows[..3].concat(), read: read.iter().map(thing_of).collect(), unseen }
            }
        }
    }
}
