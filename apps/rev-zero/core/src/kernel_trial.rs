//! Times a model of exact shapes with both kernels, step by step, for whoever makes them faster.
//!
//! Nothing here decides: how times are added up is in `kernel_times.rs`, which is proved. Each look starts from nothing, in an engine that no other part of the app uses. What comes of it is text for the speed
//! report, in numbers and words of ours. It is only used on the examples, so it may name their sliders.

use std::cell::Cell;
use std::collections::HashSet;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use crate::engine::{EngineError, ProjectFile, on_deep_stack};
#[cfg(feature = "replicad")]
use crate::engine::planner;
#[cfg(feature = "replicad")]
use crate::kernel::Input;
use crate::kernel::Stop;
use crate::kernel_times::{KINDS, StepKind, StepTime, place, put, script, sum};
use crate::second::Volume;
#[cfg(feature = "replicad")]
use crate::{
    reads::{Files, Planner, ProjectFiles, Recorder},
    replicad::Replicad,
    scripted,
    solidgrad::SolidGrad,
    source::{Parameter, ParameterControl, ParameterOverride},
};

/// How long one look may take. A kernel is asked between its steps, so a long step can take it past this.
const PATIENCE: Duration = Duration::from_secs(60);
/// How long all sliders of a model may take together.
const SLIDERS: Duration = Duration::from_secs(30);
/// Sliders that are timed in one model.
const MOST_SLIDERS: usize = 3;

/// One thing to time. Each stands alone, so that memory and heat can be read after it.
#[derive(uniffi::Enum, Clone, Copy, Debug, PartialEq, Eq)]
pub enum KernelLook {
    /// Built with OpenCascade, and again after one slider moved by one step.
    OpenCascade,
    /// The same with `SolidGrad`, and the volumes of both beside each other.
    SolidGrad,
    /// With `SolidGrad`, which works out at each step how the shape changes with one slider, and with eight.
    OneRate,
    EightRates,
    /// How the surface moves with each slider, by OpenCascade.
    Sliders,
}

/// In the order in which they are worth doing.
#[uniffi::export]
#[must_use]
pub fn kernel_looks() -> Vec<KernelLook> {
    vec![KernelLook::OpenCascade, KernelLook::SolidGrad, KernelLook::OneRate, KernelLook::EightRates, KernelLook::Sliders]
}

/// What one build took, and what of it.
#[derive(Default)]
pub(crate) struct Timed {
    /// The script with all the steps that it asked for.
    pub run: Duration,
    /// Of that, measuring for a target.
    pub measured: Duration,
    /// How often the script ran. More than once only for a target.
    pub builds: u32,
    kinds: [StepTime; KINDS.len()],
    /// The name, the kind and the time of the longest step, in microseconds.
    longest: Option<(String, StepKind, u64)>,
    pub parts: usize,
    /// How large the model is, which says how fine its triangles are.
    pub size: Duration,
    /// Of every part, by its exact surfaces. An ordinary build does not need it.
    pub volume: Duration,
    pub volumes: Vec<Volume>,
    triangles: usize,
    meshes: StepTime,
    /// Whether each solid's volume changes with a size as it has to, in a session that works that out.
    pub swells: Vec<Option<bool>>,
}

impl Timed {
    pub fn put(&mut self, name: &str, kind: StepKind, time: StepTime) {
        put(&mut self.kinds, kind, time);
        if self.longest.as_ref().is_none_or(|(.., longest)| *longest < time.longest) {
            self.longest = Some((name.to_owned(), kind, time.longest));
        }
    }

    pub fn meshed(&mut self, triangles: usize, took: Duration) {
        self.triangles += triangles;
        let took = micros(took);
        self.meshes = self.meshes.and(StepTime { asked: 1, made: 1, took, longest: took });
    }

    /// What a person waits for.
    fn all(&self) -> Duration {
        self.run + self.size + Duration::from_micros(self.meshes.took)
    }
}

fn micros(time: Duration) -> u64 {
    u64::try_from(time.as_micros()).unwrap_or(u64::MAX)
}

/// Runs the script with its targets, and says how long it took and how much of that was measuring for these.
#[cfg(feature = "replicad")]
pub(crate) fn timed_run<M>(
    input: &Input<'_>,
    stop: &Stop,
    build: &dyn Fn(&rev_zero_replicad::Program, &str) -> Result<M, rev_zero_replicad::Error>,
    measure: &dyn Fn(&M) -> Result<crate::facts::Made, EngineError>,
) -> Result<(M, Timed), EngineError> {
    let (builds, measured) = (Cell::new(0), Cell::new(Duration::ZERO));
    let build = |program: &rev_zero_replicad::Program, values: &str| {
        builds.set(builds.get() + 1);
        build(program, values)
    };
    let measure = |model: &M| {
        let began = Instant::now();
        let made = measure(model);
        measured.set(measured.get() + began.elapsed());
        made
    };
    let began = Instant::now();
    let (model, _) = scripted::run(input, stop, &scripted::Maker { build: &build, measure: &measure })?;
    Ok((model, Timed { run: began.elapsed(), measured: measured.get(), builds: builds.get(), ..Timed::default() }))
}

/// What a step of `SolidGrad` does, by the word that the script side has for it (`core/solidgrad/src/steps.rs`).
pub(crate) fn kind_of_step(name: &str) -> StepKind {
    match name {
        "box" | "cylinder" | "sphere" | "extrude" | "revolve" => StepKind::Solids,
        "loft" | "sweep" => StepKind::Swept,
        "union" | "cut" | "common" => StepKind::Joined,
        "blend" => StepKind::Rounded,
        "shell" => StepKind::Hollowed,
        "place" | "stretch" | "standing" => StepKind::Placed,
        "edges" | "faces" | "measure" | "bounds" | "away" | "along" | "normal" | "outline" | "apart" => StepKind::Asked,
        _ => StepKind::Other,
    }
}

/// What a call of OpenCascade does, by the class it belongs to. Most of the work is in few of them, and the rest is counted as
/// other.
pub(crate) fn kind_of_call(name: &str) -> StepKind {
    let class = name.trim_start_matches("new ").split(['#', '.']).next().unwrap_or_default();
    let is = |words: &[&str]| words.iter().any(|word| class.contains(word));
    if is(&["BRepAlgoAPI", "ReplicadBoolean", "UnifySameDomain", "BOPAlgo"]) {
        StepKind::Joined
    } else if is(&["BRepFilletAPI"]) {
        StepKind::Rounded
    } else if is(&["MakeThickSolid", "MakeOffset"]) {
        StepKind::Hollowed
    } else if is(&["MakePipe", "ThruSections", "BRepFill"]) {
        StepKind::Swept
    } else if is(&["BRepPrimAPI", "BRepLib", "BRepBuilderAPI_Make", "BRepBuilderAPI_Sewing", "ShapeFix", "GC_", "GCE2d"]) {
        StepKind::Solids
    } else if is(&["BRepBuilderAPI_Transform", "BRepBuilderAPI_GTransform", "gp_"]) {
        StepKind::Placed
    } else if is(&["Adaptor", "BRepExtrema", "BRepGProp", "GProp", "Bnd", "TopExp", "TopoDS", "BRep_Tool", "BRepTools", "ProjectPoint", "ShapeHasher", "HLR"]) {
        StepKind::Asked
    } else {
        StepKind::Other
    }
}

fn word(kind: StepKind) -> &'static str {
    match kind {
        StepKind::Solids => "first solids",
        StepKind::Swept => "swept and lofted",
        StepKind::Joined => "joined and cut",
        StepKind::Rounded => "rounded",
        StepKind::Hollowed => "hollowed",
        StepKind::Placed => "moved",
        StepKind::Asked => "asked about",
        StepKind::Other => "other",
    }
}

fn ms(micros: u64) -> String {
    format!("{:.1}", micros as f64 / 1_000.0)
}

/// What was learnt from the look before, for the next to be held against.
#[derive(Default)]
struct Known {
    /// By OpenCascade: how long it took, how long after one slider moved, and the volumes.
    first: Option<(Duration, Option<Duration>, Vec<Volume>)>,
    /// How long `SolidGrad` took without any rates.
    plain: Option<Duration>,
}

/// One model, to be built with both kernels.
#[derive(uniffi::Object)]
pub struct KernelTrial {
    files: Vec<ProjectFile>,
    entry: String,
    stop: Stop,
    known: Mutex<Known>,
}

#[uniffi::export]
impl KernelTrial {
    #[uniffi::constructor]
    #[must_use]
    pub fn new(files: Vec<ProjectFile>, entry: String) -> Self {
        Self { files, entry, stop: Stop::default(), known: Mutex::default() }
    }

    /// Ends what runs, as soon as the kernel looks.
    pub fn stop(&self) {
        self.stop.now();
    }

    /// Lines for the report. A model that a kernel cannot build is no error: then they say why.
    pub fn look(&self, at: KernelLook) -> Result<Vec<String>, EngineError> {
        let lines = on_deep_stack(|| self.lines(at));
        // Without an end of its own, somebody has stopped it.
        self.stop.check()?;
        Ok(lines.unwrap_or_else(|error| {
            vec![format!("{}: {}", called(at), why(&error))]
        }))
    }
}

fn why(error: &EngineError) -> String {
    if *error == EngineError::Cancelled { format!("took longer than {} seconds", PATIENCE.as_secs()) } else { error.to_string() }
}

fn called(look: KernelLook) -> &'static str {
    match look {
        KernelLook::OpenCascade => "OpenCascade",
        KernelLook::SolidGrad => "SolidGrad",
        KernelLook::OneRate => "SolidGrad with 1 rate",
        KernelLook::EightRates => "SolidGrad with 8 rates",
        KernelLook::Sliders => "Rates of the surface",
    }
}

#[cfg(not(feature = "replicad"))]
impl KernelTrial {
    fn lines(&self, _at: KernelLook) -> Result<Vec<String>, EngineError> {
        Err(EngineError::Internal { reason: format!("{} cannot be built here, with {} files", self.entry, self.files.len()) })
    }
}

#[cfg(feature = "replicad")]
impl KernelTrial {
    fn known(&self) -> std::sync::MutexGuard<'_, Known> {
        self.known.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn lines(&self, at: KernelLook) -> Result<Vec<String>, EngineError> {
        let mut files = ProjectFiles::default();
        for ProjectFile { path, bytes } in &self.files {
            files.set(path, bytes.as_deref().unwrap_or_default());
        }
        let files = Recorder::new(&(Arc::new(files) as Arc<dyn Files>));
        let planner = planner();
        fn whole<'a>(path: &'a str, files: &'a Recorder, planner: &'a Planner, overrides: &'a [ParameterOverride]) -> Input<'a> {
            Input { path, files, overrides, planner }
        }
        let input = whole(&self.entry, &files, &planner, &[]);
        let text = input.text()?;
        scripted::forget(&self.entry, &text);
        let sliders: Vec<Slider> = scripted::controls(&input)?.iter().filter_map(Slider::of).collect();
        let (stop, name) = (self.stop.within(PATIENCE), called(at));
        if matches!(at, KernelLook::OneRate | KernelLook::EightRates) && self.known().plain.is_none() {
            return Ok(vec![format!("{name}: not tried, because it does not build without")]);
        }
        if at == KernelLook::Sliders {
            return self.sliders(&input, &sliders, name);
        }
        let mut seen = HashSet::new();
        let (replicad, solidgrad) = match at {
            KernelLook::OpenCascade => (Some(Replicad::alone()), None),
            KernelLook::OneRate => (None, Some(SolidGrad::carrying(1))),
            KernelLook::EightRates => (None, Some(SolidGrad::carrying(8))),
            _ => (None, Some(SolidGrad::default())),
        };
        let mut build = |overrides: &[ParameterOverride]| match (&replicad, &solidgrad) {
            (Some(kernel), _) => kernel.timed(&whole(&self.entry, &files, &planner, overrides), &mut seen, &stop),
            (_, Some(kernel)) => kernel.timed(&whole(&self.entry, &files, &planner, overrides), &mut seen, &stop),
            _ => Err(EngineError::Internal { reason: "No kernel".to_owned() }),
        };
        let first = match build(&[]) {
            Ok(first) => first,
            // What it did until then says where to look.
            Err(error) => {
                let mut until = Timed::default();
                match (&replicad, &solidgrad) {
                    // Where the step that took too long still goes on, they stay unknown.
                    (Some(kernel), _) => kernel.steps(&mut until).unwrap_or_default(),
                    (_, Some(kernel)) => kernel.steps(&mut until),
                    _ => {}
                }
                self.stop.check()?;
                let mut lines = vec![format!("{name}: {}", why(&error))];
                lines.extend(steps(&until));
                return Ok(lines);
            }
        };
        let all = first.all();
        let mut known = self.known();
        if matches!(at, KernelLook::OneRate | KernelLook::EightRates) {
            let times = known.plain.map(|plain| format!(", {} times as long as without", times(all, plain))).unwrap_or_default();
            let (right, wrong) = (first.swells.iter().filter(|it| **it == Some(true)).count(), first.swells.iter().filter(|it| **it == Some(false)).count());
            let of = first.swells.len();
            let end = if wrong > 0 { format!(", WRONG for {wrong}") } else { String::new() };
            return Ok(vec![format!("{name}: {} ms{times}; the volume's rates are right for {right} of {of} solids{end}", ms(micros(all)))]);
        }
        let after = match sliders.iter().find_map(Slider::nudged) {
            Some(nudge) => Some(build(&[nudge]).map(|after| (after.all(), after.longest.map_or(0, |(.., took)| took)))),
            None => None,
        };
        let changed = match &after {
            None => "no slider to move".to_owned(),
            Some(Ok((after, longest))) => format!("{} after one slider moved, longest step {}", ms(micros(*after)), ms(*longest)),
            Some(Err(EngineError::Cancelled)) => "not done in time after one slider moved".to_owned(),
            Some(Err(error)) => format!("does not build after one slider moved ({error})"),
        };
        let after = after.and_then(Result::ok).map(|(after, _)| after);
        let mut lines = vec![format!("{name}: {} ms, {changed}; {} parts, {} triangles", ms(micros(all)), first.parts, first.triangles)];
        lines.extend(stages(&first));
        if at == KernelLook::OpenCascade {
            known.first = Some((all, after, first.volumes));
        } else {
            known.plain = Some(all);
            if let Some((other, other_after, volumes)) = &known.first {
                let second = after.zip(*other_after).map(|(own, other)| format!(", and {} times after one slider moved", times(own, other))).unwrap_or_default();
                lines.push(format!("  {} times as long as OpenCascade{second}; {}", times(all, *other), apart(volumes, &first.volumes)));
            }
        }
        Ok(lines)
    }

    fn sliders(&self, input: &Input<'_>, sliders: &[Slider], name: &str) -> Result<Vec<String>, EngineError> {
        let stop = self.stop.within(SLIDERS);
        let kernel = Replicad::alone();
        let began = Instant::now();
        let surfaces = kernel.surfaces(input, &stop)?;
        let mut lines = vec![format!("{name}: {} ms to begin with, {} sliders", ms(micros(began.elapsed())), sliders.len())];
        for slider in sliders.iter().take(MOST_SLIDERS) {
            let began = Instant::now();
            let said = match kernel.moves(&surfaces, slider.slid(), &stop) {
                Err(EngineError::Cancelled) => {
                    lines.push(format!("  {}: not done within {} s", slider.name, SLIDERS.as_secs()));
                    break;
                }
                Err(error) => error.to_string(),
                Ok((moves, builds)) => {
                    let side = |which: fn(&rev_zero_analysis::Moves) -> &Result<rev_zero_analysis::Speeds, String>| {
                        let why = moves.iter().find_map(|moves| which(moves).as_ref().err());
                        why.map_or_else(|| "known".to_owned(), |why| format!("none, {why}"))
                    };
                    format!("{builds} builds; for less {}; for more {}", side(|moves| &moves.below), side(|moves| &moves.above))
                }
            };
            lines.push(format!("  {}: {} ms, {said}", slider.name, ms(micros(began.elapsed()))));
        }
        Ok(lines)
    }
}

/// How many times as long, such as “1.6”.
fn times(one: Duration, other: Duration) -> String {
    format!("{:.1}", one.as_secs_f64() / other.as_secs_f64().max(1e-6))
}

/// What the time went to.
fn stages(of: &Timed) -> Vec<String> {
    let all = sum(&of.kinds);
    let own = script(micros(of.run), all.took, micros(of.measured));
    let target = if of.builds > 1 { format!(", {} builds for a target with {} ms of measuring", of.builds, ms(micros(of.measured))) } else { String::new() };
    let mut lines = vec![format!("  script {}, steps {}, size {}, triangles {} (longest {}){target}; volumes {} more", ms(own), ms(all.took), ms(micros(of.size)), ms(of.meshes.took), ms(of.meshes.longest), ms(micros(of.volume)))];
    lines.extend(steps(of));
    lines
}

/// The steps by their kind, and the longest.
fn steps(of: &Timed) -> Vec<String> {
    let kinds = KINDS.into_iter().map(|kind| (kind, of.kinds[place(kind)])).filter(|(_, time)| time.took >= 100);
    let kinds: Vec<String> = kinds.map(|(kind, time)| format!("{} {} in {}", word(kind), ms(time.took), time.made)).collect();
    let mut lines = if kinds.is_empty() { Vec::new() } else { vec![format!("  steps: {}", kinds.join(", "))] };
    if let Some((name, kind, took)) = &of.longest {
        lines.push(format!("  longest step {} ms: {name} ({})", ms(*took), word(*kind)));
    }
    lines
}

fn apart(one: &[Volume], other: &[Volume]) -> String {
    if one.len() != other.len() {
        return format!("{} and {} parts", one.len(), other.len());
    }
    let most = one.iter().zip(other).map(|(one, other)| (one.volume - other.volume).abs() / one.volume.abs().max(1e-9)).fold(0.0, f64::max);
    format!("volumes at most {:.4} % apart", most * 100.0)
}

/// A slider of the model.
#[cfg(feature = "replicad")]
struct Slider {
    name: String,
    value: f64,
    ends: (f64, f64),
    step: Option<f64>,
}

#[cfg(feature = "replicad")]
impl Slider {
    fn of(parameter: &Parameter) -> Option<Self> {
        let ParameterControl::Slider { min, max, step } = parameter.control else { return None };
        Some(Self { name: parameter.name.clone(), value: parameter.literal.parse().ok()?, ends: (min, max), step })
    }

    /// The smallest change that a finger can make, as the app's other timing has it.
    fn nudged(&self) -> Option<ParameterOverride> {
        let (least, most) = self.ends;
        let step = self.step.unwrap_or((most - least) / 100.0);
        let next = if self.value + step <= most { self.value + step } else { self.value - step };
        (step > 0.0 && next >= least).then(|| self.at(next))
    }

    fn at(&self, value: f64) -> ParameterOverride {
        ParameterOverride { name: self.name.clone(), literal: format!("{value:?}") }
    }

    fn slid(&self) -> crate::laned::Slid {
        let name = self.name.clone();
        let values = move |value: f64| scripted::written(&[ParameterOverride { name: name.clone(), literal: format!("{value:?}") }]);
        crate::laned::Slid { name: self.name.clone(), value: self.value, ends: self.ends, values: Box::new(values) }
    }
}
