//! Where every study is answered, whoever asks: the person's "Check it", the assistant's tool or a script. A lane that
//! works out another kind adds its line to the `match` here, and sets the kind ready in `words.rs`.
//!
//! Nothing here decides: what a study may ask is in `words.rs`, and this hands it to whoever answers its kind.

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use super::{Study, StudyBody, StudyFault, StudyFlow, StudyHeat, StudyKind, StudyModel, StudyOutcome, equation::equation, kind_row, seepage::seepage, study_problems};
use crate::analysis::{Cpu, Runner, Stop};
use crate::{FieldHelp, Helped, PartMesh};

/// A placed part of the drawing.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct StudyPlacedPart {
    pub mesh: PartMesh,
    /// As in [`crate::Instance`].
    pub transform: Vec<f32>,
    pub name: Option<String>,
    /// An id of the materials table. `None` when nobody has said.
    pub material: Option<String>,
}

/// Answers studies one after another, and keeps what it worked out for the next.
#[derive(uniffi::Object)]
pub struct StudyDesk {
    heat: Mutex<StudyHeat>,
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

#[uniffi::export]
impl StudyDesk {
    /// `bytes` is what it may use, from `memory_plan`.
    #[uniffi::constructor]
    pub fn new(bytes: u64) -> Self {
        Self {
            heat: Mutex::new(StudyHeat::new(bytes)),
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
        let bodies: Vec<StudyBody> =
            parts.into_iter().map(|part| StudyBody::new(part.name, part.mesh, part.transform, part.material.as_deref())).collect();
        let model = StudyModel::new(&bodies, &study)?;
        let runner: &dyn Runner = self.runner.as_ref();
        match study.kind {
            StudyKind::Heat => open(&self.heat).answer(&study, &model, runner, &stop),
            StudyKind::Seepage => seepage(&mut open(&self.heat), self.bytes / 2, &study, &model, runner, &stop),
            StudyKind::Flow => open(&self.flow).answer(&study, &model, self.help.as_ref(), &stop),
            StudyKind::Equation => equation(&mut open(&self.heat), &study, &model, runner, &stop),
            _ => Err(StudyFault::one(format!("The app cannot work out a study of {} yet.", row.word))),
        }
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
        if let Ok(mut flow) = self.flow.try_lock() {
            flow.clear();
        }
    }
}

impl StudyDesk {
    /// Solves of heat that were done, and answers that were added up from kept ones.
    pub fn heat_counts(&self) -> (u32, u32) {
        open(&self.heat).counts()
    }

    /// Flows that were worked out.
    pub fn flow_count(&self) -> u32 {
        open(&self.flow).count()
    }
}
