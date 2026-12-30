//! Claims about a model, proved or refused: "a bolt of 5 mm passes here", "there is a wall of 2 mm around the hole".
//!
//! A claim is checked against the formula of the model, for the sliders as they stand or for every position of them. The
//! answer is never a guess. `Kept` and `Broken` are each proved in `specs/geometry/Promises.lean` to mean what they say;
//! what is neither is said to be open.
//!
//! Nothing here decides: it hands the model and the numbers to the proved checks in `promise.rs`, `triangles.rs` and `gap.rs`.

mod asked;
mod between;
pub(crate) mod bounds;
mod cells;
pub(crate) mod form;
mod gap;
mod outcome;
mod parts;
pub(crate) mod promise;
mod reads;
pub(crate) mod search;
mod slopes;
mod solid;
mod stands;
mod triangles;
mod words;

use std::cell::LazyCell;

use crate::inspect::{Claimed, Measured, Surface};
use crate::engine::EngineError;
use crate::kernel::{Identity, Input, KeyHasher, ShapeKey, Stop};
use crate::source::{Parameter, ParameterControl, ParameterOverride};
use bounds::{Bounds, ONE, fit};
use promise::{Kind, Promise, Region};
use search::Found;

pub use asked::{ClaimsAsked, claims_asked};
pub use outcome::ClaimsOutcome;
use search::MOST_WORK;
pub use words::{ClaimsTold, claims_told};

/// What is said about the material in a region.
#[derive(uniffi::Enum, Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ClaimKind {
    /// There is none in it, so something of that shape fits or passes. Touching is allowed.
    Free,
    /// It is full.
    Solid,
    /// There is none outside it.
    Within,
    /// Two parts keep their distance everywhere. For [`ClaimRegion::Parts`] only.
    Apart,
    /// The whole model has a volume between two. For [`ClaimRegion::Volume`] only.
    Weighs,
    /// The mesh follows the model's formula: material and air of each are within a distance of the other's. For
    /// [`ClaimRegion::Surface`] only.
    Follows,
}

/// Where. Every number is a number, or an expression with the names that the model declares, such as `bore + 4`.
#[derive(uniffi::Enum, Clone, Debug, PartialEq)]
pub enum ClaimRegion {
    Box { from: Vec<String>, to: Vec<String> },
    /// Round, from one point to another that differs from it along one axis.
    Rod { from: Vec<String>, to: Vec<String>, diameter: String },
    /// A rod with a hole: the wall around a hole of that diameter.
    Tube { from: Vec<String>, to: Vec<String>, diameter: String, hole: String },
    Ball { center: Vec<String>, diameter: String },
    /// All that is between two parts, by their names, which are to be at least `gap` apart. A part goes with all that is
    /// joined to it.
    Parts { one: String, other: String, gap: String },
    /// Between two volumes, in cubic millimetres.
    Volume { least: String, most: String },
    /// The model's surface, and the distance that it may be off. All of it, or with `from` and `to` what is in a box.
    Surface { within: String, from: Vec<String>, to: Vec<String> },
}

#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct Claim {
    /// What it means to the person, in a few words.
    pub name: String,
    pub kind: ClaimKind,
    pub region: ClaimRegion,
}

#[derive(uniffi::Enum, Clone, Debug, PartialEq)]
pub enum ClaimAnswer {
    /// Proved.
    Kept,
    /// False, at this point and with these values of the sliders. `by` is about how far off it is, in millimetres where the
    /// model's formula measures distance. A volume is off as a whole: it has no point, and `by` is below zero when there is too
    /// little.
    Broken { at: Vec<f64>, by: f64, values: Vec<ParameterOverride> },
    /// Neither could be shown, and why.
    Open { reason: String },
}

#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct CheckedClaim {
    pub claim: Claim,
    pub answer: ClaimAnswer,
    /// The sliders it was checked for at every position.
    pub sliders: Vec<String>,
    /// Pieces of space that were looked at.
    pub pieces: u64,
    /// What the numbers of the region are with the sliders as they stand, in the order of [`ClaimRegion::numbers`]. Empty when
    /// one of them is not a number.
    pub numbers: Vec<f64>,
}

/// A slider that is left open.
pub(crate) struct Slider {
    pub name: String,
    pub from: f64,
    pub to: f64,
    pub step: Option<f64>,
}

impl Slider {
    /// The nearest position that a person can set.
    fn nearest(&self, value: f64) -> f64 {
        let near = match self.step {
            Some(step) if step > 0.0 => self.from + ((value - self.from) / step).round() * step,
            _ => value,
        };
        // As many places as anyone would write.
        ((near * 1e6).round() / 1e6).clamp(self.from, self.to)
    }
}

impl ClaimRegion {
    /// Its numbers in the order in which [`ClaimRegion::placed`] takes them. Half a diameter is written as a model would.
    pub(crate) fn numbers(&self) -> Vec<String> {
        let half = |d: &String| format!("({d}) / 2");
        match self {
            Self::Box { from, to } => [&from[..], &to[..]].concat(),
            Self::Rod { from, to, diameter } => [&from[..], &to[..], &[half(diameter)]].concat(),
            Self::Tube { from, to, diameter, hole } => [&from[..], &to[..], &[half(diameter), half(hole)]].concat(),
            Self::Ball { center, diameter } => [&center[..], &[half(diameter)]].concat(),
            Self::Parts { gap, .. } => vec![gap.clone()],
            Self::Volume { least, most } => vec![least.clone(), most.clone()],
            Self::Surface { within, from, to } => [std::slice::from_ref(within), &from[..], &to[..]].concat(),
        }
    }

    /// How many numbers it has when every point has three.
    fn count(&self) -> usize {
        match self {
            Self::Box { .. } => 6,
            Self::Rod { .. } => 7,
            Self::Tube { .. } => 8,
            Self::Ball { .. } => 4,
            Self::Parts { .. } => 1,
            Self::Surface { from, to, .. } => if from.is_empty() && to.is_empty() { 1 } else { 7 },
            Self::Volume { .. } => 2,
        }
    }

    fn placed(&self, numbers: &[Option<form::Id>]) -> Result<Region, String> {
        let wanted = self.count();
        if numbers.len() != wanted {
            return Err("A point needs three numbers".to_owned());
        }
        let written = self.numbers();
        let known = |i: usize| numbers[i].ok_or_else(|| unknown(&written[i]));
        let n = (0..wanted).map(known).collect::<Result<Vec<_>, _>>()?;
        let round = || {
            let along: Vec<usize> = (0..3).filter(|axis| n[*axis] != n[axis + 3]).collect();
            let [axis] = along[..] else {
                return Err("The two ends must differ along exactly one of x, y and z".to_owned());
            };
            let across: Vec<form::Id> = (0..3).filter(|other| *other != axis).map(|other| n[other]).collect();
            Ok((axis as u32, [across[0], across[1]], n[axis], n[axis + 3]))
        };
        Ok(match self {
            Self::Box { .. } => Region::Box(std::array::from_fn(|axis| [n[axis], n[axis + 3]])),
            Self::Rod { .. } => {
                let (axis, center, from, to) = round()?;
                Region::Rod { axis, center, radius: n[6], from, to }
            }
            Self::Tube { .. } => {
                let (axis, center, from, to) = round()?;
                Region::Tube { axis, center, radius: n[6], hole: n[7], from, to }
            }
            Self::Ball { .. } => Region::Ball { center: [n[0], n[1], n[2]], radius: n[3] },
            Self::Parts { .. } => return Err("The model is one formula, so it has no parts to keep apart".to_owned()),
            Self::Volume { .. } | Self::Surface { .. } => return Err(NOT_A_PAIR.to_owned()),
        })
    }
}

/// Prove or refuse claims about the model of a file: with the sliders as they are, or, with `everywhere`, for every position of
/// all of them.
pub(crate) fn of_model(input: &Input, claims: &[Claim], everywhere: bool, stop: &Stop) -> Result<Vec<CheckedClaim>, EngineError> {
    let kernel = input.planner.kernel(input.path)?;
    // As they stand now, for whoever reads the answer too.
    let controls = kernel.controls(input)?;
    let sliders = if everywhere { sliders(&controls) } else { Vec::new() };
    let mut checked = kernel.check(input, claims, &sliders, MOST_WORK, stop)?;
    for one in &mut checked {
        let numbers = crate::field::numbers(input, &controls, &one.claim.region.numbers());
        one.numbers = numbers.into_iter().collect::<Option<_>>().unwrap_or_default();
    }
    Ok(checked)
}

/// For each claim a name for all that [`of_model`] would read of the model for it.
pub(crate) fn names_of_model(input: &Input, claims: &[Claim], everywhere: bool, stop: &Stop) -> Result<Vec<ShapeKey>, EngineError> {
    let kernel = input.planner.kernel(input.path)?;
    let sliders = if everywhere { sliders(&kernel.controls(input)?) } else { Vec::new() };
    let names = kernel.name_claims(input, claims, &sliders, stop)?;
    // One that was stopped half-way is no name of what is there.
    stop.check()?;
    Ok(names)
}

fn sliders(controls: &[Parameter]) -> Vec<Slider> {
    let slider = |control: &Parameter| match control.control {
        ParameterControl::Slider { min, max, step } => Some(Slider { name: control.name.clone(), from: min, to: max, step }),
        _ => None,
    };
    controls.iter().filter_map(slider).collect()
}

/// Half a diameter is spoken of as the diameter that was written.
fn unknown(text: &str) -> String {
    let written = text.strip_prefix('(').and_then(|rest| rest.strip_suffix(") / 2")).unwrap_or(text);
    format!("“{written}” is not a number in this model")
}

/// Whether a point is inside a closed surface, as far as it can be told.
pub(crate) fn is_around(surface: &Surface, at: [f64; 3]) -> bool {
    solid::read(&surface.verts, &surface.tris).is_ok_and(|mesh| between::is_inside(&mesh, solid::whole(at.map(|x| x * triangles::TICKS))))
}

/// The assistant's tool never makes such a claim.
const NOT_A_PAIR: &str = "Two parts can only be apart, a volume can only be weighed, and only a surface can follow a formula";

const NO_FORMULA: &str = "Only a model that is made from one formula can be compared with it";

/// The surface that claims are about and its triangles, or for each why there is none.
fn read_whole(measured: &Measured) -> (Result<&Claimed, String>, Result<triangles::Mesh, String>) {
    let whole = measured.claimed.as_ref().ok_or("The model has too much detail, or parts that cannot be joined, so it cannot be checked".to_owned());
    let mesh = whole.clone().and_then(|whole| solid::read(&whole.mesh.verts, &whole.mesh.tris));
    (whole, mesh)
}

/// What the numbers of a claim's region come to.
fn known_numbers(claim: &Claim, number: &impl Fn(&str) -> Option<f64>) -> Result<Vec<f64>, String> {
    let known = |text: &String| number(text).ok_or_else(|| unknown(text));
    let numbers = claim.region.numbers().iter().map(known).collect::<Result<Vec<_>, _>>()?;
    if numbers.len() == claim.region.count() { Ok(numbers) } else { Err("A point needs three numbers".to_owned()) }
}

fn counted_once(measured: &Measured) -> Result<(), String> {
    if measured.clashes.is_empty() && measured.passed_over == 0 {
        return Ok(());
    }
    Err("Some of its parts are in the same place, or may be, and that would be counted twice".to_owned())
}

/// A name for all that a claim reads, and for the code that checks it.
pub(crate) fn named(read: &impl std::hash::Hash) -> ShapeKey {
    let mut hasher = KeyHasher::new(Identity { id: "claim", version: "1" });
    read.hash(&mut hasher);
    hasher.key()
}

/// For each claim a name for what [`check_solid`] reads of the model for it. When it is the same for two models, an answer for
/// the one is true of the other. A claim that cannot be checked is named by the reason.
pub(crate) fn name_solid(measured: &Measured, claims: &[Claim], number: impl Fn(&str) -> Option<f64>, stop: &Stop) -> Vec<ShapeKey> {
    let (whole, mesh) = read_whole(measured);
    let read = |claim: &Claim| {
        let mesh = mesh.as_ref().map_err(Clone::clone)?;
        let numbers = known_numbers(claim, &number)?;
        match (&claim.region, claim.kind) {
            (ClaimRegion::Parts { one, other, .. }, ClaimKind::Apart) => {
                let [one, other] = parts::two_parts(whole.clone()?, [one, other])?;
                let parts = [solid::read(&one.verts, &one.tris)?, solid::read(&other.verts, &other.tris)?];
                Ok(solid::Read::Gap { gap: numbers[0].to_bits(), parts: parts.map(|part| reads::all(&part)) })
            }
            (ClaimRegion::Volume { .. }, ClaimKind::Weighs) => {
                counted_once(measured)?;
                let [least, most] = solid::limits([numbers[0], numbers[1]])?;
                Ok(solid::Read::Volume { least, most, is: mesh.volume6() })
            }
            (ClaimRegion::Surface { .. }, ClaimKind::Follows) => Err(NO_FORMULA.to_owned()),
            (ClaimRegion::Parts { .. } | ClaimRegion::Volume { .. } | ClaimRegion::Surface { .. }, _)
            | (_, ClaimKind::Apart | ClaimKind::Weighs | ClaimKind::Follows) => Err(NOT_A_PAIR.to_owned()),
            (region, kind) => solid::read_by(mesh, kind, region, &numbers, stop),
        }
    };
    claims.iter().map(|claim| named(&read(claim))).collect()
}

/// Check claims about triangles, as they are. `number` says what one of a region's numbers comes to.
pub(crate) fn check_solid(
    measured: &Measured,
    claims: &[Claim],
    number: impl Fn(&str) -> Option<f64>,
    stop: &Stop,
) -> Vec<CheckedClaim> {
    let (whole, mesh) = read_whole(measured);
    let one = |claim: &Claim, pieces: &mut usize| {
        let mesh = mesh.as_ref().map_err(Clone::clone)?;
        let numbers = known_numbers(claim, &number)?;
        match (&claim.region, claim.kind) {
            (ClaimRegion::Parts { one, other, .. }, ClaimKind::Apart) => {
                let [one, other] = parts::two_parts(whole.clone()?, [one, other])?;
                between::decide(solid::read(&one.verts, &one.tris)?, solid::read(&other.verts, &other.tris)?, numbers[0], stop, pieces)
            }
            (ClaimRegion::Volume { .. }, ClaimKind::Weighs) => {
                counted_once(measured)?;
                *pieces += mesh.faces.len();
                solid::weigh(mesh, [numbers[0], numbers[1]])
            }
            (ClaimRegion::Surface { .. }, ClaimKind::Follows) => Err(NO_FORMULA.to_owned()),
            (ClaimRegion::Parts { .. } | ClaimRegion::Volume { .. } | ClaimRegion::Surface { .. }, _)
            | (_, ClaimKind::Apart | ClaimKind::Weighs | ClaimKind::Follows) => Err(NOT_A_PAIR.to_owned()),
            (region, kind) => solid::decide(mesh, kind, region, &numbers, stop, pieces),
        }
    };
    let checked = claims.iter().map(|claim| {
        let mut pieces = 0;
        let answer = answered(one(claim, &mut pieces));
        CheckedClaim { claim: claim.clone(), answer, sliders: Vec::new(), pieces: pieces as u64, numbers: Vec::new() }
    });
    checked.collect()
}

fn answered(found: Result<Found, String>) -> ClaimAnswer {
    match found {
        Ok(Found::Kept) => ClaimAnswer::Kept,
        Ok(Found::Broken { at, by }) => ClaimAnswer::Broken { at, by, values: Vec::new() },
        Ok(Found::Open) => ClaimAnswer::Open { reason: "It is too close to call".to_owned() },
        Err(reason) => ClaimAnswer::Open { reason },
    }
}

/// Whether a claim about a formula is one about the triangles that it was turned into.
pub(crate) fn is_about_triangles(claim: &Claim) -> bool {
    matches!(claim.region, ClaimRegion::Volume { .. } | ClaimRegion::Surface { .. })
}

/// Check a claim about the triangles that a formula was turned into.
#[expect(clippy::too_many_arguments, reason = "all of it is what one claim is checked against")]
fn on_mesh(
    form: &mut form::Form,
    model: promise::Model,
    claim: &Claim,
    numbers: &[Option<form::Id>],
    sliders: &[Slider],
    mesh: &Result<triangles::Mesh, String>,
    stop: &Stop,
    pieces: &mut usize,
) -> Result<Found, String> {
    if !sliders.is_empty() {
        return Err("This can be proved with the sliders as they are now, and not for every position of them".to_owned());
    }
    let written = claim.region.numbers();
    let known = |i: usize| numbers.get(i).copied().flatten().and_then(|id| form.value(id)).ok_or_else(|| unknown(&written[i]));
    let numbers = (0..written.len()).map(known).collect::<Result<Vec<_>, _>>()?;
    if numbers.len() != claim.region.count() {
        return Err("A point needs three numbers".to_owned());
    }
    let mesh = mesh.as_ref().map_err(Clone::clone)?;
    match (&claim.region, claim.kind, &numbers[..]) {
        (ClaimRegion::Volume { .. }, ClaimKind::Weighs, [least, most]) => {
            *pieces += mesh.faces.len();
            solid::weigh(mesh, [*least, *most])
        }
        (ClaimRegion::Surface { .. }, ClaimKind::Follows, [within, over @ ..]) => {
            let over = if let [a, b, c, d, e, f] = *over { Some([[a, b, c], [d, e, f]]) } else { None };
            let edges = stands::edges(form, model).ok_or("The size of the model is not known")?;
            stands::decide(mesh, &cells::Formula::new(form, model), edges, *within, over, stop, pieces)
        }
        _ => Err(NOT_A_PAIR.to_owned()),
    }
}

/// Check claims about a formula. `numbers` holds what [`ClaimRegion::numbers`] came to, for one claim after another.
pub(crate) fn check(
    form: &mut form::Form,
    model: promise::Model,
    claims: &[Claim],
    mut numbers: &[Option<form::Id>],
    sliders: &[Slider],
    most: usize,
    stop: &Stop,
    measure: impl Fn() -> Option<Measured>,
) -> Vec<CheckedClaim> {
    // Only what is about the triangles needs them.
    let mesh = LazyCell::new(|| match measure().and_then(|measured| measured.claimed.map(|claimed| claimed.mesh)) {
        Some(surface) => solid::read(&surface.verts, &surface.tris),
        None => Err("The model has too much detail to be checked".to_owned()),
    });
    let open: Vec<Bounds> = sliders
        .iter()
        .map(|slider| Bounds { lo: (slider.from * ONE as f64).floor() as i64, hi: (slider.to * ONE as f64).ceil() as i64 })
        .collect();
    let mut one = |claim: &Claim, numbers: &[Option<form::Id>]| {
        if is_about_triangles(claim) {
            let mut pieces = 0;
            let answer = on_mesh(form, model, claim, numbers, sliders, &mesh, stop, &mut pieces);
            return (answered(answer), pieces as u64);
        }
        let region = match claim.region.placed(numbers) {
            Ok(region) => region,
            Err(reason) => return (ClaimAnswer::Open { reason }, 0),
        };
        let kind = match claim.kind {
            ClaimKind::Free => Kind::Free,
            ClaimKind::Solid => Kind::Solid,
            ClaimKind::Within => Kind::Within,
            ClaimKind::Apart | ClaimKind::Weighs | ClaimKind::Follows => return (ClaimAnswer::Open { reason: NOT_A_PAIR.to_owned() }, 0),
        };
        if open.iter().any(|side| fit(side.lo.into(), side.hi.into()).is_none()) {
            return (ClaimAnswer::Open { reason: "A slider reaches too far to be checked".to_owned() }, 0);
        }
        let Some(promise) = Promise::new(form, kind, model, region, &open) else {
            let reason = "The region holds nothing: an end is not above its beginning, or a diameter is not above zero";
            return (ClaimAnswer::Open { reason: reason.to_owned() }, 0);
        };
        let mut pieces = 0;
        let answer = match search::decide(&promise, most, stop, &mut pieces) {
            Found::Kept => ClaimAnswer::Kept,
            Found::Broken { mut at, by } => {
                // Somewhere a person can go and look, where it is false as well.
                let near: Vec<f64> =
                    at[..3].iter().copied().chain(sliders.iter().zip(&at[3..]).map(|(s, v)| s.nearest(*v))).collect();
                let exact: Vec<i64> = near.iter().map(|value| promise::parts(*value)).collect();
                if promise.is_broken_at(&exact, &mut Vec::new()) {
                    at = near;
                }
                let values = sliders.iter().zip(&at[3..]);
                ClaimAnswer::Broken {
                    values: values
                        .map(|(slider, value)| ParameterOverride { name: slider.name.clone(), literal: value.to_string() })
                        .collect(),
                    at: at[..3].to_vec(),
                    by,
                }
            }
            Found::Open => ClaimAnswer::Open { reason: "It could not be decided in the time allowed".to_owned() },
        };
        (answer, pieces as u64)
    };
    claims
        .iter()
        .map(|claim| {
            let (own, rest) = numbers.split_at(claim.region.numbers().len().min(numbers.len()));
            numbers = rest;
            let (answer, pieces) = one(claim, own);
            CheckedClaim {
                claim: claim.clone(),
                answer,
                sliders: sliders.iter().map(|slider| slider.name.clone()).collect(),
                pieces,
                numbers: Vec::new(),
            }
        })
        .collect()
}
