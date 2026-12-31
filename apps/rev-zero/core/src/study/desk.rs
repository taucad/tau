//! Where every study is answered, whoever asks: the person's "Check it", the assistant's tool or a script. A lane that
//! works out another kind adds its line to the `match` here, and sets the kind ready in `words.rs`.
//!
//! Nothing here decides: what a study may ask is in `words.rs`, and this hands it to whoever answers its kind.

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use super::{
    Study, StudyBody, StudyElectric, StudyFault, StudyFlow, StudyHeat, StudyKind, StudyModel, StudyOutcome, StudyRing, StudyShake, StudyStrength,
    equation::equation, kind_row, model::is_called, seepage::seepage, stand::{Stand, name_of, seen}, study_problems,
};
use super::at_rest;
use crate::analysis::{Cpu, Runner, Stop};
use crate::electronics::is_ours;
use crate::{FieldHelp, Helped, PartMesh};
use super::lightest::lightest;
// In a line of its own, so that lanes that add a kind do not clash.
use super::{balance::balance, circuit::{circuit, is_on_board}, printing::printing};

/// A placed part of the drawing.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct StudyPlacedPart {
    pub mesh: PartMesh,
    /// As in [`crate::Instance`].
    pub transform: Vec<f32>,
    pub name: Option<String>,
    /// An id of the materials table. `None` when nobody has said.
    pub material: Option<String>,
    /// The circuits of the model's boards ([`crate::Build::circuits`]), on its first part or on any.
    pub circuits: Vec<String>,
}

/// Answers studies one after another, and keeps what it worked out for the next.
#[derive(uniffi::Object)]
pub struct StudyDesk {
    heat: Mutex<StudyHeat>,
    strength: Mutex<StudyStrength>,
    electric: Mutex<StudyElectric>,
    ring: Mutex<StudyRing>,
    shake: Mutex<StudyShake>,
    flow: Mutex<StudyFlow>,
    stop: Mutex<Stop>,
    bytes: u64,
    /// Who does the sums.
    runner: Box<dyn Runner + Send>,
    /// The same help, for flows.
    help: Option<Arc<dyn FieldHelp>>,
}

fn open<T>(lock: &Mutex<T>) -> MutexGuard<'_, T> {
    lock.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The circuits that a study of one reads. No other study reads any.
fn circuits_of(study: &Study, parts: &mut [StudyPlacedPart]) -> Vec<String> {
    let mut all: Vec<String> = parts.iter_mut().flat_map(|part| std::mem::take(&mut part.circuits)).filter(|_| study.kind == StudyKind::Circuit).collect();
    // A study in states asks what an assembly wires together, and one over time a board.
    all.retain(|text| is_ours(text) == study.states.is_some());
    // A board that is there twice is one circuit.
    all.sort_unstable();
    all.dedup();
    all
}

fn bodies(parts: Vec<StudyPlacedPart>) -> Vec<StudyBody> {
    parts.into_iter().map(|part| StudyBody::new(part.name, part.mesh, part.transform, part.material.as_deref())).collect()
}

#[uniffi::export]
impl StudyDesk {
    /// `bytes` is what it may use, from `memory_plan`.
    #[uniffi::constructor]
    pub fn new(bytes: u64) -> Self {
        Self {
            heat: Mutex::new(StudyHeat::new(bytes)),
            strength: Mutex::new(StudyStrength::new(bytes)),
            electric: Mutex::new(StudyElectric::new(bytes)),
            ring: Mutex::new(StudyRing::new(bytes)),
            shake: Mutex::new(StudyShake::new(bytes)),
            flow: Mutex::new(StudyFlow::new(bytes / 2)),
            stop: Mutex::default(),
            bytes,
            runner: Box::new(Cpu),
            help: None,
        }
    }

    /// One that lets the graphics processor do what is large enough. It takes memory beyond `bytes`: up to 300 for each
    /// node of a grid, until [`Self::clear`].
    #[uniffi::constructor]
    pub fn helped(bytes: u64, help: Arc<dyn FieldHelp>) -> Self {
        Self { runner: Box::new(Helped::new(help.clone())), help: Some(help), ..Self::new(bytes) }
    }

    /// Works a study out, which can take seconds, so never on the main thread. Fields are in the order of `parts`. One
    /// that still runs is stopped.
    pub fn answer(&self, study: Study, parts: Vec<StudyPlacedPart>) -> Result<StudyOutcome, StudyFault> {
        self.work(study, parts, None)
    }

    /// The same for the project's checklist, which keeps the answer under `read`, the name that [`Self::reads`] gave. When it is
    /// not the name of what is handed over here, there is no answer.
    pub fn answer_of(&self, study: Study, parts: Vec<StudyPlacedPart>, read: Vec<u8>) -> Result<StudyOutcome, StudyFault> {
        self.work(study, parts, Some(&read))
    }

    /// Stands for everything that the study reads of these parts, for the project's checklist: 16 bytes. Another shape, place
    /// beside each other, material or load gives another name. A limit, a title, a part that the study does not look at and
    /// moving all of it do not. Another build of the app does.
    ///
    /// `None` for what cannot be answered: a study with problems, one of a kind that has no solver yet, or of a part that is gone.
    pub fn reads(&self, study: Study, parts: Vec<StudyPlacedPart>) -> Option<Vec<u8>> {
        // In a circuit it is a component, which is looked for on the board below.
        let is_there = |of: &str| study.kind == StudyKind::Circuit || parts.iter().any(|part| is_called(part.name.as_deref(), of));
        if parts.is_empty() || !kind_row(study.kind).is_ready || !study_problems(&study).is_empty() || !study.of.as_deref().is_none_or(is_there) {
            return None;
        }
        let (mut study, mut parts) = (study, parts);
        Stand::off(&mut study, &mut parts);
        let circuits = circuits_of(&study, &mut parts);
        if study.states.is_some() {
            return at_rest::name_of(&study, &circuits);
        }
        if study.kind == StudyKind::Circuit && !is_on_board(&study, &circuits) {
            return None;
        }
        Some(name_of(&study, &seen(&study, bodies(parts)), &circuits).to_vec())
    }

    /// Stops what runs, soon.
    pub fn stop(&self) {
        open(&self.stop).now();
    }

    /// Lets go of everything that is kept, for a memory warning. What runs goes on.
    pub fn clear(&self) {
        if let Ok(mut heat) = self.heat.try_lock() {
            heat.clear();
        }
        if let Ok(mut strength) = self.strength.try_lock() {
            strength.clear();
        }
        if let Ok(mut electric) = self.electric.try_lock() {
            electric.clear();
        }
        if let Ok(mut ring) = self.ring.try_lock() {
            ring.clear();
        }
        if let Ok(mut shake) = self.shake.try_lock() {
            shake.clear();
        }
        if let Ok(mut flow) = self.flow.try_lock() {
            flow.clear();
        }
    }
}

impl StudyDesk {
    fn work(&self, study: Study, parts: Vec<StudyPlacedPart>, read: Option<&[u8]>) -> Result<StudyOutcome, StudyFault> {
        let mut problems = study_problems(&study);
        let row = kind_row(study.kind);
        if problems.is_empty() && !row.is_ready {
            problems.push(format!("The app cannot work out a study of {} yet.", row.word));
        }
        if !problems.is_empty() {
            return Err(StudyFault::Problems { problems });
        }
        let stop = Stop::default();
        std::mem::replace(&mut *open(&self.stop), stop.clone()).now();
        let (mut study, mut parts) = (study, parts);
        let stand = Stand::off(&mut study, &mut parts);
        let circuits = circuits_of(&study, &mut parts);
        if study.states.is_some() {
            return at_rest::answer(&study, &circuits, read);
        }
        let bodies = seen(&study, bodies(parts));
        if read.is_some_and(|read| read != name_of(&study, &bodies, &circuits)) {
            return Err(StudyFault::one("The model or the study is another one than the check was made for."));
        }
        // It asks about a component, which is no part of the model.
        let on_board = || circuit(&study, &circuits, &bodies);
        if study.kind == StudyKind::Circuit {
            return on_board();
        }
        let model = StudyModel::new(&bodies, &study)?;
        let runner: &dyn Runner = self.runner.as_ref();
        let outcome = match study.kind {
            StudyKind::Heat => open(&self.heat).answer(&study, &model, runner, &stop),
            StudyKind::Strength => open(&self.strength).answer(&study, &model, &mut open(&self.heat), runner, &stop),
            StudyKind::Seepage => seepage(&mut open(&self.heat), self.bytes / 2, &study, &model, runner, &stop),
            StudyKind::Charge => open(&self.electric).charge(&study, &model, runner, &stop),
            StudyKind::Circuit => on_board(),
            StudyKind::Current => open(&self.electric).current(&study, &model, runner, &stop),
            StudyKind::Magnetism => open(&self.electric).magnetism(&study, &model, runner, &stop),
            StudyKind::Flow => open(&self.flow).answer(&study, &model, self.help.as_ref(), &stop),
            StudyKind::Equation => equation(&mut open(&self.heat), &study, &model, runner, &stop),
            StudyKind::Tones | StudyKind::Sound | StudyKind::Buckling => open(&self.ring).answer(&study, &model, runner, &stop),
            StudyKind::Shaking | StudyKind::Knock => open(&self.shake).answer(&study, &model, runner, &stop),
            StudyKind::Balance => balance(&study, &model),
            StudyKind::Lightest => lightest(self.bytes, &study, &model, runner, &stop),
            StudyKind::Printing => printing(self.bytes, &study, &model, runner, &stop),
        };
        outcome.map(|mut outcome| {
            stand.back(&mut outcome);
            outcome
        })
    }

    /// Solves of heat that were done, and answers that were added up from kept ones.
    pub fn heat_counts(&self) -> (u32, u32) {
        open(&self.heat).counts()
    }

    /// The same for strength.
    pub fn strength_counts(&self) -> (u32, u32) {
        open(&self.strength).counts()
    }

    /// Grids of charge or current that were solved.
    pub fn electric_count(&self) -> u32 {
        open(&self.electric).solved()
    }

    /// The same for tones, sound and buckling.
    pub fn ring_counts(&self) -> (u32, u32) {
        open(&self.ring).counts()
    }

    /// Flows that were worked out.
    pub fn flow_count(&self) -> u32 {
        open(&self.flow).count()
    }
}
