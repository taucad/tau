//! Assemblies in OpenUSD.
//!
//! An assembly makes no geometry of its own. It places models, each planned by the kernel that
//! reads it, so one assembly can hold a printed core from one kernel and a machined housing from
//! another. [`mapper`] is what lets a USD reference name a model file directly.

mod controls;
mod export;
mod joints;
mod look;
mod mapper;
mod polygons;

use std::sync::Arc;

use openusd::gf::Mat4d;
use openusd::usd::{Attribute, Prim, PrimPredicate, Stage};
use openusd::vt::Value;
use openusd_schemas::geom::{self, ImageableExt as _};

use crate::engine::{EngineError, ExportFormat};
use crate::inspect::Measured;
use crate::kernel::{Identity, Input, Kernel, Part, Plan, Stop};
use crate::matrix::Matrix;
use crate::parts::DisplayMode;
use crate::reads::{Files as _, Kernels, Recorder};
use crate::source::Parameter;

pub(crate) use export::{fused, measured, package};
use mapper::{Mapper, PARAMETERS, SOURCE};

const IDENTITY: Identity = Identity { id: "usd", version: "1" };

pub(crate) struct Usd;

fn failed(error: impl std::fmt::Display) -> EngineError {
    EngineError::Geometry { reason: format!("The assembly cannot be read: {error}") }
}

fn open(path: &str, files: &Recorder, kernels: &Kernels) -> Result<Stage, EngineError> {
    Stage::builder()
        .resolver(Mapper { files: files.clone(), kernels: kernels.clone() })
        .schema_registry(openusd_schemas::schema_registry())
        .open(&format!("/{path}"))
        .map_err(failed)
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
fn matrix(from: Mat4d) -> Matrix {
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

impl Usd {
    /// The parts of one prim that stands for a model.
    fn part(
        prim: &Prim,
        source: &str,
        at: &Matrix,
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
        let mut values = Vec::new();
        for attribute in prim.authored_attributes().map_err(failed)? {
            if let Some(name) = attribute.name().strip_prefix(PARAMETERS)
                && let Some(value) = attribute.get::<Value>().map_err(failed)?
            {
                values.push((name.to_owned(), value));
            }
        }
        let (overrides, problems) = mapper::overrides(&kernel.parameters(text), values);
        plan.warnings.extend(problems.iter().map(|problem| place(&format!("“{source}” {problem}"))));

        let child = match input.planner.plan_within(source, &overrides, input.files, stop) {
            Ok(child) => child,
            Err(EngineError::Cancelled) => return Err(EngineError::Cancelled),
            // One broken part must not take the others off the screen.
            Err(error) => {
                plan.errors.push(place(&format!("“{source}”: {error}")));
                return Ok(());
            }
        };
        plan.warnings.extend(child.warnings.iter().map(|warning| place(&format!("“{source}”: {warning}"))));
        plan.errors.extend(child.errors.iter().cloned());
        plan.echoes.extend(child.echoes.iter().cloned());
        let look = look::of(prim).map_err(failed)?;
        plan.parts.extend(child.parts.iter().map(|part| Part {
            name: Some(Arc::clone(&name)),
            transform: at.then_inside(&part.transform),
            color: look.color.or(part.color),
            finish: look.finish,
            // Spans are of the entry file, and this part's statement is in another.
            span: None,
            ..part.clone()
        }));
        Ok(())
    }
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
        controls::list(&open(input.path, input.files, &input.planner.kernels)?, input.files, &input.planner.kernels)
    }

    fn plan(&self, input: &Input<'_>, stop: &Stop) -> Result<Plan, EngineError> {
        if input.files.digest(input.path).is_none() {
            return Err(EngineError::Geometry { reason: format!("There is no file “{}”", input.path) });
        }
        let stage = open(input.path, input.files, &input.planner.kernels)?;
        let mut plan = Plan { warnings: controls::apply(&stage, input.overrides)?, ..Plan::default() };
        plan.warnings.extend(joints::pose(&stage)?);
        let space = Space::of(&stage)?;
        let mut places = geom::XformCache::default();
        for prim in stage
            .prim("/")
            .map_err(failed)?
            .filtered_descendants(PrimPredicate::DEFAULT.with_instance_proxies(true))
            .map_err(failed)?
        {
            stop.check()?;
            let prim = prim.map_err(failed)?;
            let source = source_of(&prim.attribute(SOURCE));
            let drawn = source.is_some() || prim.is_a("Gprim").map_err(failed)?;
            if !drawn || !shown(&prim)? {
                continue;
            }
            let world = matrix(places.local_to_world_transform(&prim).map_err(failed)?);
            let placed = space.to_ours.then_inside(&world);
            match source {
                Some(source) => {
                    Self::part(&prim, &source, &placed.then_inside(&space.from_ours), input, stop, &mut plan)?;
                }
                None => match polygons::recipe(&prim).map_err(failed)? {
                    Some(recipe) => {
                        let look = look::of(&prim).map_err(failed)?;
                        plan.parts.push(Part {
                            name: Some(prim.path().to_string().into()),
                            recipe: Arc::new(recipe),
                            transform: placed,
                            color: look.color,
                            finish: look.finish,
                            mode: DisplayMode::Solid,
                            span: None,
                        });
                    }
                    None => plan.warnings.push(format!("{}: only meshes and models are shown", prim.path())),
                },
            }
        }
        plan.errors.extend(stage.composition_errors().iter().map(ToString::to_string));
        plan.warnings.extend(mixed_units(&stage));
        Ok(plan)
    }

    fn export(&self, input: &Input<'_>, format: ExportFormat, stop: &Stop) -> Result<Vec<u8>, EngineError> {
        export::fused(&self.plan(input, stop)?, format, stop)
    }

    fn measure(&self, input: &Input<'_>, most: usize, stop: &Stop) -> Result<Measured, EngineError> {
        export::measured(&self.plan(input, stop)?, most, stop)
    }

    // Everything an assembly could keep is kept as plans.
    fn trim(&self, _bytes: usize) {}
    fn clear(&self) {}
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
