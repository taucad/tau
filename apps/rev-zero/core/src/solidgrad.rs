//! The same TypeScript as `replicad`, built by SolidGrad.
//!
//! Nothing here decides anything but how a model is handed over: which kernel builds a script is in `exact`.

use std::collections::{HashMap, HashSet};
use std::hash::Hasher as _;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use openrscad_geom::Mesh;
use rev_zero_replicad::{Error, Program, Scripts};
use rev_zero_solidgrad::{Session, Shape as Solid, Stopped, stopping};
use serde_json::Value;

use crate::claims::exactly::Skin;
use crate::engine::{EngineError, ExportFormat};
use crate::facts::{Made, Measures};
use crate::inspect::{CONTACT, Depth, LoosePart, MAXIMUM_TRIANGLES, Measured, Place, Surface};
use crate::kernel::{
    ExactShape, Identity, Input, Kernel, KeyHasher, Part, Plan, Recipe, Region, Shape, ShapeKey, Stop, no_flat_pattern,
};
use crate::kernel_news;
use crate::kernel_times::StepTime;
use crate::kernel_trial::{Timed, kind_of_step, timed_run};
use crate::matrix::Matrix;
use crate::parts::DisplayMode;
use crate::replicad::{CHECKED, EXPORTED, Fineness, Said, Stuff, high, names, told, unknown_materials, unknown_ways};
use crate::scripted::{self, Maker};
use crate::second::Volume;
use crate::source::Parameter;
use crate::values::{ModelFacts, RuleNow};

const IDENTITY: Identity = Identity { id: "solidgrad", version: "SolidGrad 0.11.0, 81c6c22, Rev0 1" };

pub(crate) struct SolidGrad {
    scripts: Scripts,
    session: Arc<Session>,
    /// One script at a time, as they share the steps that were made before.
    turn: Mutex<()>,
}

impl Default for SolidGrad {
    fn default() -> Self {
        Self::with(Session::default())
    }
}

impl SolidGrad {
    /// One whose steps work out this many rates beside each shape.
    pub fn carrying(rates: usize) -> Self {
        Self::with(Session::carrying(rates))
    }

    fn with(session: Session) -> Self {
        let session = Arc::new(session);
        let steps = Arc::clone(&session);
        Self { scripts: Scripts::new(Box::new(move |step| steps.answer(step))), session, turn: Mutex::new(()) }
    }
}

/// One part of a model: its solids, which stay what they are.
struct OnePart {
    solids: Vec<Arc<Solid>>,
    title: String,
    stuff: Stuff,
}

struct Model {
    parts: Vec<OnePart>,
    warnings: Vec<String>,
    echoes: Vec<String>,
}

fn failed(reason: String) -> EngineError {
    EngineError::Geometry { reason }
}

fn placed_at(solid: &Solid) -> Matrix {
    let [x, y, z] = solid.placed;
    Matrix([x, y, z, [0.0, 0.0, 0.0, 1.0]])
}

/// Triangles where the solid is.
fn mesh(solid: &Solid, fineness: Fineness) -> Result<Mesh, EngineError> {
    let made = solid.mesh(fineness.stray, fineness.turn).map_err(failed)?;
    Ok(Mesh { verts: made.points, tris: made.triangles })
}

/// Puts a solid's triangles where the solid is, beside those of others. A copy that a mirror made is turned right side out.
fn append(all: &mut Mesh, solid: &Solid, Mesh { verts, tris }: &Mesh) {
    let (to, first) = (placed_at(solid), all.verts.len() as u32);
    let is_mirrored = solid.is_mirrored();
    all.verts.extend(verts.iter().map(|point| to.apply(*point)));
    all.tris.extend(tris.iter().map(|&[a, b, c]| {
        let [a, b, c] = if is_mirrored { [a, c, b] } else { [a, b, c] };
        [a + first, b + first, c + first]
    }));
}

/// The same for the kernel, which also asks it within a step.
fn stopped(stop: &Stop) -> Stopped {
    let stop = stop.clone();
    Arc::new(move || stop.check().is_err())
}

/// Side by side in one mesh.
fn together(solids: &[Arc<Solid>], fineness: Fineness, stop: &Stop) -> Result<Mesh, EngineError> {
    let mut all = Mesh { verts: Vec::new(), tris: Vec::new() };
    for solid in solids {
        stop.check()?;
        let made = stopping(stopped(stop), || mesh(solid, fineness));
        stop.check()?;
        append(&mut all, solid, &made?);
    }
    Ok(all)
}

/// What the script says about a part beside its shape.
fn said(part: &Value) -> Said<'_> {
    let number = |value: &Value| value.as_f64().unwrap_or(0.0);
    let list = |name: &str, length: usize| part[name].as_array().filter(|list| list.len() == length);
    Said {
        color: list("color", 3).map(|color| [number(&color[0]), number(&color[1]), number(&color[2]), number(&part["opacity"])]),
        finish: list("finish", 2).map(|given| [number(&given[0]), number(&given[1])]),
        material: part["material"].as_str().unwrap_or_default(),
        made: part["made"].as_str().unwrap_or_default(),
        density: part["density"].as_f64().filter(|density| *density > 0.0),
    }
}

impl SolidGrad {
    fn run(&self, input: &Input<'_>, stop: &Stop) -> Result<Model, EngineError> {
        let began = Instant::now();
        let _turn = self.turn.lock().unwrap_or_else(PoisonError::into_inner);
        kernel_news::took("SolidGrad, waiting for its turn", began.elapsed());
        stop.check()?;
        self.session.spent();
        let build = |program: &Program, values: &str| {
            let made = self.build(program, values, stop);
            let longest = self.session.spent().values().map(|step| step.longest).max().unwrap_or(0);
            kernel_news::took("SolidGrad, longest step of a build", Duration::from_micros(longest));
            made
        };
        let (mut model, mut warnings) = scripted::run(input, stop, &Maker { build: &build, measure: &|model| model.made(stop) })?;
        warnings.append(&mut model.warnings);
        Ok(Model { warnings, ..model })
    }

    fn build(&self, program: &Program, values: &str, stop: &Stop) -> Result<Model, Error> {
        self.session.begin(stopped(stop));
        let ran = self.scripts.run(program, values, &|| stop.check().is_err());
        // The script may have told of a step that gave up as if it were a fault of the model.
        if stop.check().is_err() {
            return Err(Error::Stopped);
        }
        let (parts, echoes) = ran?;
        let (mut warnings, echoes) = told(echoes);
        let lost = || Error::Failed("The parts of the model were lost".to_owned());
        let parts: Vec<Value> = serde_json::from_str(&parts).map_err(|_| lost())?;
        warnings.extend(unknown_materials(parts.iter().map(said)));
        warnings.extend(unknown_ways(parts.iter().map(said)));
        let read = |part: &Value| {
            let shape = &part["shape"];
            let names = shape.as_array().map_or(std::slice::from_ref(shape), Vec::as_slice);
            let solids = names.iter().map(|name| name.as_str().and_then(|name| self.session.shape(name)).ok_or_else(lost));
            Ok(OnePart {
                solids: solids.collect::<Result<_, Error>>()?,
                title: part["name"].as_str().filter(|title| !title.is_empty()).unwrap_or("Part").to_owned(),
                stuff: Stuff::of(&said(part)),
            })
        };
        Ok(Model { parts: parts.iter().map(read).collect::<Result<_, Error>>()?, warnings, echoes })
    }

    /// As [`Replicad::timed`](crate::replicad::Replicad::timed).
    pub fn timed(&self, input: &Input<'_>, seen: &mut HashSet<[u8; 16]>, stop: &Stop) -> Result<Timed, EngineError> {
        let _turn = self.turn.lock().unwrap_or_else(PoisonError::into_inner);
        self.session.spent();
        let (model, mut timed) = timed_run(input, stop, &|program, values| self.build(program, values, stop), &|model: &Model| model.made(stop))?;
        timed.parts = model.parts.len();
        self.steps(&mut timed);
        let began = Instant::now();
        let fineness = model.fineness();
        timed.size = began.elapsed();
        let began = Instant::now();
        for part in &model.parts {
            stop.check()?;
            let volume = part.solids.iter().map(|solid| solid.volume()).sum::<Result<f64, String>>().map_err(failed)?;
            timed.volumes.push(Volume { title: part.title.clone(), volume });
        }
        timed.volume = began.elapsed();
        for solid in model.solids() {
            if seen.insert(solid.name) {
                stop.check()?;
                let began = Instant::now();
                let made = mesh(&solid, fineness)?;
                timed.meshed(made.tris.len(), began.elapsed());
                timed.swells.push(solid.swells().map_err(failed)?);
            }
        }
        Ok(timed)
    }

    /// Adds the steps since the last look, also those of a model that came to nothing.
    pub fn steps(&self, timed: &mut Timed) {
        for (name, step) in self.session.spent() {
            let time = StepTime { asked: step.asked, made: step.made, took: step.took, longest: step.longest };
            timed.put(&name, kind_of_step(&name), time);
        }
    }

    /// The volume of each part, by its exact solids, with the sizes that the model's wishes led to when it was built last.
    pub fn volumes(&self, input: &Input<'_>, stop: &Stop) -> Result<Vec<Volume>, EngineError> {
        let _turn = self.turn.lock().unwrap_or_else(PoisonError::into_inner);
        let model = scripted::settled(input, |program, values| self.build(program, values, stop))?;
        let measure = |part: OnePart| {
            stop.check()?;
            let volume = part.solids.iter().map(|solid| solid.volume()).sum::<Result<f64, String>>().map_err(failed)?;
            Ok(Volume { title: part.title, volume })
        };
        model.parts.into_iter().map(measure).collect()
    }
}

impl Model {
    fn solids(&self) -> Vec<Arc<Solid>> {
        self.parts.iter().flat_map(|part| part.solids.iter().cloned()).collect()
    }

    /// Measured on the triangles that are drawn, as with Replicad.
    fn made(&self, stop: &Stop) -> Result<Made, EngineError> {
        let fineness = self.fineness();
        let measure = |part: &OnePart| {
            let density = part.stuff.made_of.as_ref().map(|made_of| made_of.density);
            Ok((part.title.clone(), Measures::of(&together(&part.solids, fineness, stop)?, density)))
        };
        Ok(Made { parts: self.parts.iter().map(measure).collect::<Result<_, EngineError>>()? })
    }

    /// For all the parts together, as with Replicad.
    fn fineness(&self) -> Fineness {
        let (mut low, mut high_) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
        for [from, to] in self.solids().iter().map(|solid| solid.around()) {
            for axis in 0..3 {
                low[axis] = low[axis].min(from[axis]);
                high_[axis] = high_[axis].max(to[axis]);
            }
        }
        let size = (0..3).map(|axis| (high_[axis] - low[axis]).max(0.0).powi(2)).sum::<f64>().sqrt();
        high(if size.is_finite() { size } else { 1.0 })
    }
}

impl Kernel for SolidGrad {
    fn identity(&self) -> Identity {
        IDENTITY
    }

    fn extensions(&self) -> &'static [&'static str] {
        &["ts", "js"]
    }

    fn parameters(&self, text: &str) -> Vec<Parameter> {
        scripted::parameters(text)
    }

    fn facts(&self, input: &Input<'_>) -> Result<ModelFacts, EngineError> {
        scripted::facts(input)
    }

    fn rules(&self, input: &Input<'_>) -> Result<Vec<RuleNow>, EngineError> {
        scripted::rules(input)
    }

    fn controls(&self, input: &Input<'_>) -> Result<Vec<Parameter>, EngineError> {
        scripted::controls(input)
    }

    fn plan(&self, input: &Input<'_>, stop: &Stop) -> Result<Plan, EngineError> {
        let model = self.run(input, stop)?;
        let fineness = model.fineness();
        let title = model.parts.first().map(|part| part.title.clone()).unwrap_or_default();
        let names = names(model.parts.iter().map(|part| part.title.clone()).collect());
        let mut parts = Vec::new();
        for (part, name) in model.parts.into_iter().zip(names) {
            parts.extend(part.solids.into_iter().map(|solid| {
                let mut hasher = KeyHasher::new(IDENTITY);
                hasher.write(&solid.name);
                hasher.write_u64(fineness.stray.to_bits());
                Part {
                    name: name.clone(),
                    within: None,
                    transform: placed_at(&solid),
                    recipe: Arc::new(Waiting { key: hasher.key(), solid, fineness }),
                    color: part.stuff.color,
                    finish: part.stuff.finish.clone(),
                    mode: DisplayMode::Solid,
                    made_of: part.stuff.made_of.clone(),
                    made: part.stuff.made,
                    given: None,
                    span: None,
                }
            }));
        }
        Ok(Plan { parts, title, warnings: model.warnings, echoes: model.echoes, ..Plan::default() })
    }

    fn export(&self, input: &Input<'_>, format: ExportFormat, stop: &Stop) -> Result<Vec<u8>, EngineError> {
        if format == ExportFormat::Dxf {
            return Err(no_flat_pattern());
        }
        let model = self.run(input, stop)?;
        let solids = model.solids();
        if solids.is_empty() {
            return Err(failed("There is no solid to export".to_owned()));
        }
        if format == ExportFormat::Step {
            let [solid] = &solids[..] else {
                return Err(failed("SolidGrad writes a STEP file of one part only. Replicad can write several".to_owned()));
            };
            return solid.step().map(String::into_bytes).map_err(failed);
        }
        let high = model.fineness();
        let fineness = Fineness { stray: high.stray.min(EXPORTED), ..high };
        let mesh = match self.session.joined(&solids) {
            Some(whole) => together(&[whole], fineness, stop)?,
            None => together(&solids, fineness, stop)?,
        }
        .welded(CONTACT);
        Ok(match format {
            ExportFormat::Stl => mesh.to_binary_stl(),
            ExportFormat::ThreeMf => mesh.to_3mf(),
            ExportFormat::Obj => mesh.to_obj().into_bytes(),
            ExportFormat::Step | ExportFormat::Dxf => return Err(no_flat_pattern()),
            ExportFormat::Usdz | ExportFormat::Mjcf => {
                return Err(EngineError::Internal { reason: "It is written from the plan".to_owned() });
            }
        })
    }

    fn exact(&self, _input: &Input<'_>, _look: &mut dyn FnMut(&Skin) -> bool, _stop: &Stop) -> Result<ExactShape, EngineError> {
        Ok(ExactShape::Unknown("SolidGrad does not say how far its triangles are from it"))
    }

    fn measure(&self, input: &Input<'_>, depth: Depth<'_>, stop: &Stop) -> Result<Measured, EngineError> {
        if depth == Depth::Quick {
            return scripted::quick(input, depth, stop);
        }
        let model = self.run(input, stop)?;
        let mut measured = Measured::default();
        let (mut triangles, mut loose) = (0, Vec::new());
        let mut meshes: HashMap<[u8; 16], Mesh> = HashMap::new();
        let names = names(model.parts.iter().map(|part| part.title.clone()).collect());
        for (part, called) in model.parts.iter().zip(names) {
            // A script makes a shape over many lines, so there is no one line to point at.
            let place = Place { name: part.title.clone(), line: 1, span: None };
            let mut all = Mesh { verts: Vec::new(), tris: Vec::new() };
            for solid in &part.solids {
                stop.check()?;
                if !meshes.contains_key(&solid.name) {
                    meshes.insert(solid.name, mesh(solid, CHECKED)?.welded(CONTACT));
                }
                append(&mut all, solid, &meshes[&solid.name]);
            }
            triangles += all.tris.len();
            if all.verts.is_empty() {
                measured.empty.push(place);
            } else {
                let Stuff { made_of, made, .. } = &part.stuff;
                let way = depth.way(called.as_deref(), *made, made_of.as_ref().and_then(|made_of| made_of.id));
                loose.push(LoosePart { place, points: all.verts, tris: all.tris, is_own: true, way });
            }
        }
        if triangles > MAXIMUM_TRIANGLES {
            return scripted::quick(input, depth, stop);
        }
        match self.session.joined(&model.solids()) {
            Some(whole) => {
                let Mesh { verts, tris } = together(&[whole], CHECKED, stop)?.welded(CONTACT);
                Ok(measured.fused(loose, &Surface { verts, tris }, depth))
            }
            // Some shapes cannot be joined into one.
            None => scripted::quick(input, depth, stop),
        }
    }

    fn ask(&self, _input: &Input<'_>, _about: &str, _stop: &Stop) -> Result<Vec<String>, EngineError> {
        Err(failed("A model that SolidGrad builds cannot be asked. Measure it, or look at it".to_owned()))
    }

    fn trim(&self, bytes: usize) {
        // A script at work still needs its steps, and may be long.
        if let Ok(_turn) = self.turn.try_lock() {
            self.scripts.trim(bytes);
        }
    }

    fn clear(&self) {
        if let Ok(_turn) = self.turn.try_lock() {
            self.scripts.trim(0);
            self.session.clear();
        }
    }
}

/// One finished solid, waiting for its triangles.
struct Waiting {
    key: ShapeKey,
    solid: Arc<Solid>,
    fineness: Fineness,
}

impl Recipe for Waiting {
    fn key(&self) -> ShapeKey {
        self.key
    }

    fn build(&self, stop: &Stop) -> Result<Shape, EngineError> {
        stop.check()?;
        let regions = Region::new(&mesh(&self.solid, self.fineness)?, None, DisplayMode::Solid);
        Ok(Shape { regions: regions.into_iter().collect(), ..Shape::default() })
    }
}
