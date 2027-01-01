//! Assemblies in OpenUSD.
//!
//! An assembly makes no geometry of its own. It places models, each planned by the kernel that
//! reads it, so one assembly can hold a printed core from one kernel and a machined housing from
//! another. [`mapper`] is what lets a USD reference name a model file directly, and [`used`] finds the parts of the
//! warehouse among the prims.

mod coil;
mod controls;
mod driven;
pub(crate) mod export;
pub(crate) mod fasten;
mod joints;
mod jumpers;
mod look;
mod mapper;
mod polygons;
mod scene;
mod scripts;
mod skin;
mod stuff;
mod tendons;
pub(crate) mod text;
mod used;

#[cfg(feature = "physics")]
pub(crate) use tendons::Drawn as DrawnTendon;
pub(crate) use jumpers::is_cord;

use std::collections::hash_map::Entry;
use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;

use openrscad_geom::Mesh;
use openusd::gf::Mat4d;
use openusd::usd::{Attribute, Prim, PrimPredicate, Stage};
use openusd::vt::Value;
use openusd_schemas::geom::{self, ImageableExt as _};

use crate::claims::exactly::Skin;
#[cfg(feature = "physics")]
use crate::electronics::driven::{Drives, driven};
use crate::electronics::{self, BenchProblem, BenchReading, OpenCircuits};
use crate::engine::{EngineError, ExportFormat, Finish, Handle, Picture, Texture};
use crate::inspect::{Depth, Measured};
use crate::kernel::{ExactShape, Identity, Input, Kernel, Part, Plan, Stop};
use crate::materials::MadeOf;
use crate::protocol::PartWay;
use crate::ways::unknown_way;
use crate::matrix::Matrix;
use crate::parts::DisplayMode;
use crate::reads::{Files, Kernels, Planner, Recorder};
use crate::values::ModelFacts;
use crate::source::{Parameter, ParameterOverride};
use crate::warehouse::datasheet::{DATASHEET, Trouble, Used, is_at, used_at};
use crate::world::{self, TrialPart, World};

pub(crate) use controls::part_controls;
pub(crate) use export::{Placed, Stood, fused, measured, package, simulated, uses};
pub(crate) use joints::told as joints_told;
pub(crate) use look::COVERS as PICTURE_COVERS;
pub(crate) use scene::{Exported, ItemPrims, Material, Pictured, live, package as package_scene, prims};
pub(crate) use mapper::is_layer;
use mapper::{Mapper, PARAMETERS, SOURCE};
pub(crate) use scripts::{Scripts, is_script};
use used::Found;

const IDENTITY: Identity = Identity { id: "usd", version: "5" };

pub(crate) struct Usd;

fn failed(error: impl std::fmt::Display) -> EngineError {
    EngineError::Geometry { reason: format!("The assembly cannot be read: {error}") }
}

fn open(path: &str, files: &Recorder, kernels: &Kernels, scripts: &Scripts) -> Result<Stage, EngineError> {
    scripts.starts(path, files)?;
    Stage::builder()
        .resolver(Mapper { files: files.clone(), kernels: kernels.clone(), scripts: scripts.clone() })
        .schema_registry(openusd_schemas::schema_registry())
        .open(&format!("/{path}"))
        .map_err(failed)
}

/// A stage with the variants that are chosen by hand.
struct Chosen {
    stage: Stage,
    /// What the file says of each that was chosen, by its name.
    written: HashMap<String, String>,
    /// The values that are left to set.
    given: Vec<ParameterOverride>,
    /// What could not be chosen.
    problems: Vec<String>,
    /// The part of the warehouse that the whole stage is, for a thing of the scene.
    thing: Option<Found>,
}

/// A choice can take away the variant that another one means. A stage that has a choice of something that is not there shows
/// nothing of that set, not even what the file says. So the stage is opened again without it, until all choices hold.
fn open_chosen(
    path: &str,
    files: &Recorder,
    kernels: &Kernels,
    overrides: &[ParameterOverride],
    scripts: &Scripts,
) -> Result<Chosen, EngineError> {
    let (mut given, mut problems) = (overrides.to_vec(), Vec::new());
    loop {
        let stage = open(path, files, kernels, scripts)?;
        // What a thing cannot be given is a fault of the thing, and not told here.
        let (thing, taken) = used::thing(&stage, files, &given)?.unzip();
        let taken = taken.unwrap_or_else(|| given.clone());
        let written = controls::choose(&stage, &taken)?;
        let stale = controls::stale(&stage, &written, &taken)?;
        if stale.is_empty() || thing.is_some() {
            return Ok(Chosen { stage, written, given: taken, problems, thing });
        }
        let (gone, left): (Vec<_>, Vec<_>) = given.into_iter().partition(|entry| stale.contains(&entry.name));
        problems.extend(gone.iter().map(controls::unsettable));
        given = left;
    }
}

/// The same with every value set, and what could not be. Every script in it holds.
fn open_set(
    path: &str,
    files: &Recorder,
    kernels: &Kernels,
    overrides: &[ParameterOverride],
    scripts: &Scripts,
) -> Result<(Stage, Vec<String>), EngineError> {
    let Checked { stage, problems, .. } = open_checked(path, files, kernels, overrides, scripts)?;
    scripts.all_hold()?;
    Ok((stage, problems))
}

/// A stage with every value set and every use of a part checked.
struct Checked {
    stage: Stage,
    problems: Vec<String>,
    /// What the parts' models say is not among what was checked: [`used::models`] asks them.
    used: Vec<Arc<Used>>,
}

fn open_checked(path: &str, files: &Recorder, kernels: &Kernels, overrides: &[ParameterOverride], scripts: &Scripts) -> Result<Checked, EngineError> {
    let Chosen { stage, given, mut problems, thing, .. } = open_chosen(path, files, kernels, overrides, scripts)?;
    problems.extend(controls::apply(&stage, &given)?);
    let mut found = used::find(&stage, files, thing, true)?;
    used::look(&stage, &mut found)?;
    let came = driven::work_out(&stage, &found)?;
    problems.extend(came.problems(&|prim| found.iter().any(|part| part.prim.as_str() == prim)));
    let used = used::check(&stage, found, &came)?;
    problems.extend(fasten::land(&stage)?);
    Ok(Checked { stage, problems, used })
}

/// How the stage measures: the way from its space to ours, millimetres with Z up.
struct Space {
    to_ours: Matrix,
    from_ours: Matrix,
}

impl Space {
    fn of(stage: &Stage) -> Result<Self, EngineError> {
        let millimetres = geom::stage_meters_per_unit(stage).map_err(failed)? * 1_000.0;
        if !(millimetres.is_finite() && millimetres > 0.0) {
            return Err(failed("its unit of length is not a size"));
        }
        let up = match geom::stage_up_axis(stage).map_err(failed)? {
            geom::UpAxis::Z => 0.0,
            _ => 90.0,
        };
        let scale = |s: f64| Matrix::scale([s, s, s]);
        Ok(Self {
            to_ours: Matrix::rotate([up, 0.0, 0.0]).then_inside(&scale(millimetres)),
            from_ours: scale(1.0 / millimetres).then_inside(&Matrix::rotate([-up, 0.0, 0.0])),
        })
    }
}

/// USD writes a point as a row before the matrix; we write it as a column after.
pub(crate) fn matrix(from: Mat4d) -> Matrix {
    let rows: [[f64; 4]; 4] = from.into();
    Matrix(std::array::from_fn(|row| std::array::from_fn(|column| rows[column][row])))
}

/// The asset path of `tau:part:source`, from the project's root.
fn source_of(attribute: &Attribute) -> Option<String> {
    match attribute.get::<Value>().ok()?? {
        Value::AssetPath(path) => {
            let path = path.resolved_path().unwrap_or(&path.authored_path);
            (!path.is_empty()).then(|| mapper::project_path(path).to_owned())
        }
        _ => None,
    }
}

impl Plan {
    /// Note the picture a part needs. Many parts may share one.
    fn show(&mut self, look: &look::Look) {
        if let (Some(path), Some(texture)) = (&look.picture, look.finish.texture)
            && !self.pictures.iter().any(|known| known.key == texture.key)
        {
            self.pictures.push(Picture { key: texture.key, path: path.clone() });
        }
    }
}

impl Usd {
    /// The parts of one prim that stands for a model.
    fn part(
        prim: &Prim,
        source: &str,
        at: &Matrix,
        (made_of, made): (Option<MadeOf>, Option<PartWay>),
        used: Option<&Used>,
        input: &Input<'_>,
        stop: &Stop,
        plan: &mut Plan,
    ) -> Result<(), EngineError> {
        let name: Arc<str> = prim.path().to_string().into();
        let place = |problem: &str| format!("{name}: {problem}");
        if mapper::is_layer(source) {
            plan.errors.push(place(&format!("point at “{source}” with a reference, not as a model")));
            return Ok(());
        }
        let Some(kernel) = input.planner.kernels.reading(source) else {
            plan.errors.push(place(&format!("nothing here can open “{source}”")));
            return Ok(());
        };
        let text = input.files.read(source);
        let Some(text) = text.as_deref().and_then(|bytes| std::str::from_utf8(bytes).ok()) else {
            plan.errors.push(place(&format!("“{source}” is not there yet")));
            return Ok(());
        };
        let (overrides, problems) = match used {
            Some(used) => mapper::given(&kernel.parameters(text), used, &used::own_values(prim, used)?),
            None => {
                let mut values = Vec::new();
                for attribute in prim.authored_attributes().map_err(failed)? {
                    if let Some(name) = attribute.name().strip_prefix(PARAMETERS)
                        && let Some(value) = attribute.get::<Value>().map_err(failed)?
                    {
                        values.push((name.to_owned(), value));
                    }
                }
                mapper::overrides(&kernel.parameters(text), values)
            }
        };
        plan.warnings.extend(problems.iter().map(|problem| place(&format!("“{source}” {problem}"))));

        let child = match input.planner.plan_within(source, &overrides, input.files, stop) {
            Ok(child) => child,
            // It says nothing about the part, so an assembly without it must not be kept as what the files make.
            Err(error @ (EngineError::Cancelled | EngineError::Unfinished { .. } | EngineError::Internal { .. })) => return Err(error),
            // One broken part must not take the others off the screen.
            Err(error) => {
                plan.errors.push(place(&format!("“{source}”: {error}")));
                return Ok(());
            }
        };
        plan.warnings.extend(child.warnings.iter().map(|warning| place(&format!("“{source}”: {warning}"))));
        plan.errors.extend(child.errors.iter().cloned());
        if child.parts.is_empty() {
            plan.hollow.extend(child.warnings.first().map(|warning| place(&format!("“{source}”: {warning}"))));
        }
        plan.echoes.extend(child.echoes.iter().cloned());
        plan.circuits.extend(child.circuits.iter().cloned());
        let look = look::of(prim, input.files).map_err(failed)?;
        plan.show(&look);
        plan.parts.extend(child.parts.iter().map(|part| Part {
            name: Some(Arc::clone(&name)),
            within: part.within.clone().or_else(|| part.name.clone()),
            transform: at.then_inside(&part.transform),
            color: look.color.or(part.color),
            // What the assembly says about it wins, and what it leaves open is the part's own.
            finish: if look.color.is_some() { look.finish } else { part.finish },
            made_of: made_of.clone().or_else(|| part.made_of.clone()),
            made: made.or(part.made),
            // Spans are of the entry file, and this part's statement is in another.
            span: None,
            ..part.clone()
        }));
        Ok(())
    }
}

/// The triangles of a mesh that is written in the file. `None` when it does not hold together.
pub(crate) fn mesh(prim: &Prim) -> Result<Option<Mesh>, EngineError> {
    Ok(polygons::recipe(prim).map_err(failed)?.map(|recipe| recipe.mesh))
}

/// What the slider of a joint is called, from the joint's path inside the assembly.
pub(crate) fn joint_control(inside: &str) -> String {
    format!("{inside}.{}", controls::JOINT)
}

/// A model as physics sees it, and what is wrong with it. An assembly says what it is made of and how it moves; any
/// other model is one thing.
pub(crate) fn world(
    planner: &Planner,
    files: &Arc<dyn Files>,
    entry: &str,
    overrides: &[ParameterOverride],
    stop: &Stop,
) -> Result<(World, Vec<world::Told>), EngineError> {
    let files = Recorder::new(files);
    let plan = planner.plan_within(entry, overrides, &files, stop)?;
    if let Some(problem) = plan.errors.first() {
        return Err(EngineError::Geometry { reason: problem.clone() });
    }
    let (mut parts, mut meshes) = (Vec::new(), HashMap::new());
    for part in plan.parts.iter().filter(|part| part.mode != DisplayMode::Background) {
        stop.check()?;
        let mesh = match meshes.entry(part.recipe.key()) {
            Entry::Occupied(known) => Arc::clone(known.get()),
            Entry::Vacant(place) => {
                let shape = part.recipe.build(stop)?;
                if let Some(problem) = shape.errors.into_iter().next() {
                    return Err(EngineError::Geometry { reason: problem });
                }
                Arc::clone(place.insert(Arc::new(export::whole(&shape.regions))))
            }
        };
        parts.push(TrialPart { name: part.name.clone().unwrap_or_else(|| entry.into()), mesh, place: part.transform });
    }
    if !mapper::is_layer(entry) {
        return Ok((world::loose(entry, &parts), Vec::new()));
    }
    // What the plan warns of is about the drawing, and whoever draws it has said so.
    let (stage, _) = open_set(entry, &files, &planner.kernels, overrides, &Scripts::until(stop))?;
    joints::pose(&stage)?;
    world::read(&stage, &Space::of(&stage)?.to_ours, &parts)
}

/// The stage of an assembly with the values that its files have, for whoever reads its circuits.
pub(crate) fn opened(planner: &Planner, files: &Arc<dyn Files>, entry: &str) -> Result<Stage, EngineError> {
    Ok(open_set(entry, &Recorder::new(files), &planner.kernels, &[], &Scripts::default())?.0)
}

/// What a person is told of the circuits of a model. A model that is no assembly has none.
pub(crate) fn circuits(planner: &Planner, files: &Arc<dyn Files>, entry: &str, overrides: &[ParameterOverride]) -> Result<OpenCircuits, EngineError> {
    if !mapper::is_layer(entry) {
        return Ok(OpenCircuits::default());
    }
    let (stage, _) = open_set(entry, &Recorder::new(files), &planner.kernels, overrides, &Scripts::default())?;
    Ok(electronics::open::said(electronics::open::read(&stage)))
}

/// The circuit of a model beside a board, with every value that is in force. A value that could not be set, or a file
/// that is not there, leaves another circuit than the one that the person has, so then none is read.
pub(crate) fn bench(
    planner: &Planner,
    files: &Arc<dyn Files>,
    entry: &str,
    overrides: &[ParameterOverride],
) -> Result<Option<BenchReading>, BenchProblem> {
    if !mapper::is_layer(entry) {
        return Ok(None);
    }
    let (stage, problems) = open_set(entry, &Recorder::new(files), &planner.kernels, overrides, &Scripts::default()).map_err(electronics::problem)?;
    let read = BenchReading::of(electronics::open::read(&stage))?;
    let missing = stage.composition_errors().first().map(ToString::to_string);
    match missing.or(problems.into_iter().next()) {
        Some(problem) if read.is_some() => Err(electronics::problem(problem)),
        _ => Ok(read),
    }
}

/// What the programs of a model's circuits drive, for a trial. `has` says whether the trial can turn a joint. A circuit that
/// cannot be read is an error: which joints its servos turn is not known then, and none may pull without a supply.
#[cfg(feature = "physics")]
pub(crate) fn drives(
    planner: &Planner,
    files: &Arc<dyn Files>,
    entry: &str,
    overrides: &[ParameterOverride],
    has: &dyn Fn(&str) -> bool,
) -> Result<Drives, EngineError> {
    let mut all = Drives::default();
    if !mapper::is_layer(entry) {
        return Ok(all);
    }
    let (stage, _) = open_set(entry, &Recorder::new(files), &planner.kernels, overrides, &Scripts::default())?;
    if !electronics::open::has_circuit(&stage).map_err(failed)? {
        return Ok(all);
    }
    let untried = |why: String| EngineError::Geometry { reason: format!("Its circuit cannot be read, so it cannot be tried. {why}") };
    let reading = electronics::open::read(&stage).map_err(|refused| untried(refused.to_string()))?;
    if let Some(newer) = reading.newer.first() {
        return Err(untried(format!("{newer}.")));
    }
    reading.circuits.iter().for_each(|circuit| all.add(driven(circuit, has)));
    Ok(all)
}

/// The tendons of an assembly that are shown, to be drawn again when things have moved. `bodies` are the paths of what
/// moves, and a tendon knows each by its place among them.
#[cfg(feature = "physics")]
pub(crate) fn drawn_tendons(
    planner: &Planner,
    files: &Arc<dyn Files>,
    entry: &str,
    overrides: &[ParameterOverride],
    bodies: &HashMap<String, usize>,
) -> Result<Vec<(String, tendons::Drawn)>, EngineError> {
    if !mapper::is_layer(entry) {
        return Ok(Vec::new());
    }
    let (stage, _) = open_set(entry, &Recorder::new(files), &planner.kernels, overrides, &Scripts::default())?;
    joints::pose(&stage)?;
    let body = |path: &openusd::sdf::Path| path.ancestors().find_map(|path| bodies.get(path.as_str()).copied());
    tendons::drawn(&stage, &Space::of(&stage)?, &body)
}

impl Kernel for Usd {
    fn identity(&self) -> Identity {
        IDENTITY
    }

    fn extensions(&self) -> &'static [&'static str] {
        mapper::LAYERS
    }

    fn parameters(&self, _text: &str) -> Vec<Parameter> {
        Vec::new()
    }

    fn controls(&self, input: &Input<'_>) -> Result<Vec<Parameter>, EngineError> {
        // What a variant offers is offered while it is chosen.
        let Chosen { stage, written, thing, .. } =
            open_chosen(input.path, input.files, &input.planner.kernels, input.overrides, &Scripts::default())?;
        fasten::land(&stage)?;
        let parts = used::find(&stage, input.files, thing, false)?;
        controls::list(&stage, input.files, &input.planner.kernels, &written, &parts)
    }

    fn facts(&self, input: &Input<'_>) -> Result<ModelFacts, EngineError> {
        // This is asked with every step of a drag, and most assemblies say nothing.
        if !driven::is_said(&input.text()?) {
            return Ok(ModelFacts::default());
        }
        let Chosen { stage, written, given, thing, .. } = open_chosen(input.path, input.files, &input.planner.kernels, input.overrides, &Scripts::default())?;
        fasten::land(&stage)?;
        let parts = used::find(&stage, input.files, thing, false)?;
        let offered = controls::list(&stage, input.files, &input.planner.kernels, &written, &parts)?;
        let taken = controls::taken(&stage, input.files, &input.planner.kernels, &parts)?;
        driven::facts(&stage, &offered, &taken, &parts, &given)
    }

    fn plan(&self, input: &Input<'_>, stop: &Stop) -> Result<Plan, EngineError> {
        if input.files.digest(input.path).is_none() {
            return Err(EngineError::Geometry { reason: format!("There is no file “{}”", input.path) });
        }
        let scripts = Scripts::until(stop);
        let Checked { stage, problems, mut used } = open_checked(input.path, input.files, &input.planner.kernels, input.overrides, &scripts)?;
        used::models(&stage, &mut used, input, stop)?;
        let mut plan = Plan { warnings: problems, ..Plan::default() };
        plan.errors.extend(used.iter().flat_map(|one| one.told()));
        // A part with a fault is not there, with all that is in it. The others are (D714).
        let is_missing = |prim: &Prim| used.iter().any(|one| !one.faults.is_empty() && is_at(&one.name, prim.path().as_str()));
        let (grips, problems) = joints::pose(&stage)?;
        plan.warnings.extend(problems);
        let space = Space::of(&stage)?;
        let millimetres = space.to_ours.determinant().abs().cbrt();
        let mut places = geom::XformCache::default();
        let density_unit = stuff::density_unit(&stage, space.to_ours.determinant().abs()).map_err(failed)?;
        if let Some(top) = controls::top(&stage) {
            let top = stage.prim(top).map_err(failed)?;
            let world = matrix(places.local_to_world_transform(&top).map_err(failed)?);
            plan.root = Some(space.to_ours.then_inside(&world).then_inside(&space.from_ours));
        }
        for prim in stage
            .prim("/")
            .map_err(failed)?
            .filtered_descendants(PrimPredicate::DEFAULT.with_instance_proxies(true))
            .map_err(failed)?
        {
            stop.check()?;
            let prim = prim.map_err(failed)?;
            if is_missing(&prim) {
                continue;
            }
            if tendons::is_one(&prim)? {
                if shown(&prim)? {
                    match tendons::recipe(&stage, &prim, &space.to_ours, millimetres, &mut places)? {
                        Ok(cord) => {
                            let look = look::of(&prim, input.files).map_err(failed)?;
                            plan.show(&look);
                            plan.parts.push(Part {
                                name: Some(prim.path().to_string().into()),
                                within: None,
                                recipe: Arc::new(cord),
                                transform: Matrix::IDENTITY,
                                color: look.color,
                                finish: look.finish,
                                mode: DisplayMode::Solid,
                                made_of: stuff::of(&prim, density_unit).map_err(failed)?,
                                made: stuff::made(&prim).map_err(failed)?.unwrap_or_default(),
                                given: None,
                                span: None,
                            });
                        }
                        Err(problem) => plan.warnings.push(format!("{}: {problem}", prim.path())),
                    }
                }
                continue;
            }
            let source = source_of(&prim.attribute(SOURCE));
            let drawn = source.is_some() || prim.is_a("Gprim").map_err(failed)?;
            if !drawn || !shown(&prim)? || tendons::is_drawing(prim.path()) {
                continue;
            }
            let world = matrix(places.local_to_world_transform(&prim).map_err(failed)?);
            let placed = space.to_ours.then_inside(&world);
            let made_of = stuff::of(&prim, density_unit).map_err(failed)?;
            let made = stuff::made(&prim).map_err(failed)?.unwrap_or_else(|word| {
                plan.warnings.push(format!("{}: {}", prim.path(), unknown_way(&word)));
                None
            });
            match source {
                Some(source) => {
                    let used = used_at(&used, prim.path().as_str()).map(|used| &**used);
                    let source = match used {
                        // That there is none has been told.
                        Some(used) => used::model(&prim, source, used, &input.planner.kernels)?.unwrap_or_default(),
                        None => source,
                    };
                    Self::part(&prim, &source, &placed.then_inside(&space.from_ours), (made_of, made), used, input, stop, &mut plan)?;
                }
                None => match polygons::recipe(&prim).map_err(failed)? {
                    Some(recipe) => {
                        let look = look::of(&prim, input.files).map_err(failed)?;
                        plan.show(&look);
                        // Its points are in the assembly's unit, not in millimetres.
                        let millimetres = space.to_ours.determinant().abs().cbrt() as f32;
                        let texture = look.finish.texture.map(|texture| Texture {
                            across_s: texture.across_s * millimetres,
                            across_t: texture.across_t * millimetres,
                            up_s: texture.up_s * millimetres,
                            up_t: texture.up_t * millimetres,
                            ..texture
                        });
                        plan.parts.push(Part {
                            name: Some(prim.path().to_string().into()),
                            within: None,
                            recipe: Arc::new(recipe),
                            transform: placed,
                            color: look.color,
                            finish: Finish { texture, ..look.finish },
                            mode: DisplayMode::Solid,
                            made_of,
                            made,
                            given: None,
                            span: None,
                        });
                    }
                    None => plan.warnings.push(format!("{}: only meshes and models are shown", prim.path())),
                },
            }
        }
        jumpers::draw(&stage, &space, input, stop, &mut plan)?;
        scripts.tell(input.path, &mut plan)?;
        stuff::give(&stage, &mut plan.parts).map_err(failed)?;
        plan.handles = handles(&stage, grips, &space, &plan.parts);
        // That a part is not there has been told.
        let missing: Vec<_> = used.iter().filter(|one| one.faults.iter().any(|fault| fault.kind == Trouble::Missing)).map(|one| format!("/{}/{DATASHEET}", one.part)).collect();
        let errors = stage.composition_errors().iter().map(ToString::to_string).collect::<Vec<_>>();
        plan.errors.extend(errors.into_iter().filter(|error| !missing.iter().any(|part| error.contains(part))));
        plan.used = used;
        plan.warnings.extend(mixed_units(&stage));
        Ok(plan)
    }

    fn export(&self, input: &Input<'_>, format: ExportFormat, stop: &Stop) -> Result<Vec<u8>, EngineError> {
        export::fused(&self.plan(input, stop)?, format, stop)
    }

    fn exact(&self, _input: &Input<'_>, _look: &mut dyn FnMut(&Skin) -> bool, _stop: &Stop) -> Result<ExactShape, EngineError> {
        Ok(ExactShape::None)
    }

    fn measure(&self, input: &Input<'_>, depth: Depth<'_>, stop: &Stop) -> Result<Measured, EngineError> {
        export::measured(&*input.planner.plan_within(input.path, input.overrides, input.files, stop)?, &input.planner.contacts, depth, stop)
    }

    // Everything an assembly could keep is kept as plans.
    fn trim(&self, _bytes: usize) {}
    fn clear(&self) {}
}

/// The joints a hand can work, in millimetres with Z up. Each part goes to the joint nearest to it.
fn handles(stage: &Stage, grips: Vec<joints::Grip>, space: &Space, parts: &[Part]) -> Vec<Handle> {
    let Some(top) = controls::top(stage) else { return Vec::new() };
    let mut names = vec![BTreeSet::new(); grips.len()];
    for name in parts.iter().filter_map(|part| part.name.as_deref()) {
        let holds = |body: &str| name.strip_prefix(body).is_some_and(|rest| rest.is_empty() || rest.starts_with('/'));
        let nearest = grips.iter().enumerate().filter(|(_, grip)| holds(grip.body.as_str()));
        if let Some((index, _)) = nearest.max_by_key(|(_, grip)| grip.body.as_str().len()) {
            names[index].insert(name.to_owned());
        }
    }
    let millimetres = space.to_ours.determinant().abs().cbrt();
    let origin = space.to_ours.apply([0.0; 3]);
    grips
        .into_iter()
        .zip(names)
        .filter(|(_, names)| !names.is_empty())
        .filter_map(|(grip, names)| {
            let axis = space.to_ours.apply(grip.axis.into());
            Some(Handle {
                parts: names.into_iter().collect(),
                control: format!("{}.{}", controls::called(&grip.control, &top)?, controls::JOINT),
                position: grip.position,
                min: grip.min,
                max: grip.max,
                turns: grip.turns,
                ratio: if grip.turns { grip.ratio } else { grip.ratio * millimetres },
                pivot: space.to_ours.apply(grip.pivot.into()).to_vec(),
                axis: std::array::from_fn::<f64, 3, _>(|i| (axis[i] - origin[i]) / millimetres).to_vec(),
            })
        })
        .collect()
}

fn shown(prim: &Prim) -> Result<bool, EngineError> {
    let Some(imageable) = geom::Imageable::from_prim(prim.clone()).map_err(failed)? else { return Ok(true) };
    let visible = imageable.compute_visibility(None).map_err(failed)? != geom::Visibility::Invisible;
    let purpose = imageable.compute_purpose().map_err(failed)?;
    Ok(visible && matches!(purpose, geom::Purpose::Default | geom::Purpose::Render))
}

/// USD does not convert between layers that measure differently, and says nothing about it.
fn mixed_units(stage: &Stage) -> Vec<String> {
    let read = |layer: &openusd::sdf::LayerHandle, field: &str| -> Option<Value> {
        layer.borrow().data().try_field(&openusd::sdf::Path::abs_root(), field).ok()?.map(std::borrow::Cow::into_owned)
    };
    let root = stage.root_layer();
    let mut problems = Vec::new();
    for identifier in stage.layer_identifiers() {
        let Ok(Some(layer)) = stage.layer(&identifier) else { continue };
        for field in ["metersPerUnit", "upAxis"] {
            let (ours, theirs) = (read(&root, field), read(&layer, field));
            if theirs.is_some() && format!("{ours:?}") != format!("{theirs:?}") {
                problems.push(format!("“{}” has another {field} than the assembly; USD does not convert it", project_name(&identifier)));
            }
        }
    }
    problems
}

fn project_name(identifier: &str) -> &str {
    mapper::project_path(identifier)
}
