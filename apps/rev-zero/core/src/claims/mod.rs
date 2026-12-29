//! Claims about a model, proved or refused: "a bolt of 5 mm passes here", "there is a wall of 2 mm around the hole".
//!
//! A claim is checked against the formula of the model, for the sliders as they stand or for every position of them. The
//! answer is never a guess. `Kept` and `Broken` are each proved in `specs/geometry/Promises.lean` to mean what they say;
//! what is neither is said to be open.

mod asked;
pub(crate) mod bounds;
pub(crate) mod form;
mod outcome;
pub(crate) mod promise;
pub(crate) mod search;
mod solid;
mod triangles;
mod words;

use crate::kernel::Stop;
use crate::source::ParameterOverride;
use bounds::{Bounds, ONE, fit};
use promise::{Kind, Promise, Region};
use search::Found;

pub use asked::{ClaimsAsked, claims_asked};
pub use outcome::ClaimsOutcome;
pub(crate) use search::MOST_WORK;
pub use words::{ClaimsTold, claims_told};

/// What is said about the material in a region.
#[derive(uniffi::Enum, Clone, Copy, Debug, PartialEq, Eq)]
pub enum ClaimKind {
    /// There is none in it, so something of that shape fits or passes. Touching is allowed.
    Free,
    /// It is full.
    Solid,
    /// There is none outside it.
    Within,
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
    /// model's formula measures distance.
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
        }
    }

    /// How many numbers it has when every point has three.
    fn count(&self) -> usize {
        match self {
            Self::Box { .. } => 6,
            Self::Rod { .. } => 7,
            Self::Tube { .. } => 8,
            Self::Ball { .. } => 4,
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
        })
    }
}

/// Half a diameter is spoken of as the diameter that was written.
fn unknown(text: &str) -> String {
    let written = text.strip_prefix('(').and_then(|rest| rest.strip_suffix(") / 2")).unwrap_or(text);
    format!("“{written}” is not a number in this model")
}

/// Check claims about triangles, as they are. `number` says what one of a region's numbers comes to.
pub(crate) fn check_solid(
    surface: Option<(&[[f64; 3]], &[[u32; 3]])>,
    claims: &[Claim],
    number: impl Fn(&str) -> Option<f64>,
    stop: &Stop,
) -> Vec<CheckedClaim> {
    let mesh = match surface {
        Some((verts, tris)) => solid::read(verts, tris),
        None => Err("The model has too much detail to be checked".to_owned()),
    };
    let one = |claim: &Claim, pieces: &mut usize| {
        let mesh = mesh.as_ref().map_err(Clone::clone)?;
        let known = |text: &String| number(text).ok_or_else(|| unknown(text));
        let numbers = claim.region.numbers().iter().map(known).collect::<Result<Vec<_>, _>>()?;
        if numbers.len() != claim.region.count() {
            return Err("A point needs three numbers".to_owned());
        }
        solid::decide(mesh, claim.kind, &claim.region, &numbers, stop, pieces)
    };
    let checked = claims.iter().map(|claim| {
        let mut pieces = 0;
        let answer = match one(claim, &mut pieces) {
            Ok(Found::Kept) => ClaimAnswer::Kept,
            Ok(Found::Broken { at, by }) => ClaimAnswer::Broken { at, by, values: Vec::new() },
            Ok(Found::Open) => ClaimAnswer::Open { reason: "It is too close to call".to_owned() },
            Err(reason) => ClaimAnswer::Open { reason },
        };
        CheckedClaim { claim: claim.clone(), answer, sliders: Vec::new(), pieces: pieces as u64, numbers: Vec::new() }
    });
    checked.collect()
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
) -> Vec<CheckedClaim> {
    let open: Vec<Bounds> = sliders
        .iter()
        .map(|slider| Bounds { lo: (slider.from * ONE as f64).floor() as i64, hi: (slider.to * ONE as f64).ceil() as i64 })
        .collect();
    let mut one = |claim: &Claim, numbers: &[Option<form::Id>]| {
        let region = match claim.region.placed(numbers) {
            Ok(region) => region,
            Err(reason) => return (ClaimAnswer::Open { reason }, 0),
        };
        let kind = match claim.kind {
            ClaimKind::Free => Kind::Free,
            ClaimKind::Solid => Kind::Solid,
            ClaimKind::Within => Kind::Within,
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
