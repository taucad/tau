//! The circuits' scripts among the files that a stage names. Each is run when USD asks for its layer, and what came of it is kept
//! here, because USD itself has no place for it.
//!
//! Nothing here decides: what a script means is in `tscircuit`, and this runs it once and keeps the answer.

#[cfg(feature = "scripts")]
use std::sync::{Arc, Mutex, PoisonError};

use super::mapper::ending;
use crate::engine::EngineError;
use crate::kernel::{Plan, Stop};
use crate::reads::Recorder;
#[cfg(feature = "scripts")]
use crate::reads::Files as _;
#[cfg(feature = "scripts")]
use crate::tscircuit::{self, Came};

/// The ending of a circuit's script, where this build can run one.
pub(super) const SCRIPT: &[&str] = if cfg!(feature = "scripts") { &["tsx"] } else { &[] };

/// What stands for a script that fails, so that the rest of its assembly is still there.
#[cfg(feature = "scripts")]
const EMPTY: &str = "#usda 1.0\n(\n    defaultPrim = \"Circuit\"\n    metersPerUnit = 0.001\n    kilogramsPerUnit = 1\n    upAxis = \"Z\"\n)\n\ndef Xform \"Circuit\"\n{\n}\n";

pub(crate) fn is_script(path: &str) -> bool {
    SCRIPT.iter().any(|known| known.eq_ignore_ascii_case(ending(path)))
}

/// What the scripts of one stage gave. Clones are one.
#[derive(Clone, Default)]
pub(crate) struct Scripts {
    stop: Stop,
    #[cfg(feature = "scripts")]
    came: Arc<Mutex<Vec<(String, Came)>>>,
}

impl Scripts {
    pub fn until(stop: &Stop) -> Self {
        Self { stop: stop.clone(), ..Self::default() }
    }
}

#[cfg(feature = "scripts")]
impl Scripts {
    /// The layer of a script, as USD reads it.
    pub fn layer(&self, path: &str, files: &Recorder) -> String {
        match self.run(path, files) {
            Ok(built) => built.text.clone(),
            Err(_) => EMPTY.to_owned(),
        }
    }

    fn run(&self, path: &str, files: &Recorder) -> Came {
        let came = tscircuit::built(path, files, &self.stop);
        let mut all = self.came.lock().unwrap_or_else(PoisonError::into_inner);
        if all.iter().all(|(known, _)| known != path) {
            all.push((path.to_owned(), came.clone()));
        }
        came
    }

    fn all(&self) -> Vec<(String, Came)> {
        self.came.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }

    /// A model that is a script and fails is no model at all.
    pub fn starts(&self, entry: &str, files: &Recorder) -> Result<(), EngineError> {
        if is_script(entry) && files.digest(entry).is_some() { self.run(entry, files).map(|_| ()) } else { Ok(()) }
    }

    /// Nobody goes on without an answer that was not given.
    pub fn answered(&self) -> Result<(), EngineError> {
        let given_up = self.all().into_iter().find_map(|(_, came)| came.err().filter(|error| matches!(error, EngineError::Cancelled | EngineError::Internal { .. })));
        given_up.map_or(Ok(()), Err)
    }

    /// For whoever cannot do with less than all of the circuit.
    pub fn all_hold(&self) -> Result<(), EngineError> {
        self.answered()?;
        match self.failed() {
            Some(reason) => Err(EngineError::Geometry { reason }),
            None => Ok(()),
        }
    }

    fn failed(&self) -> Option<String> {
        self.all().into_iter().find_map(|(path, came)| Some(format!("“{path}”: {}", came.err()?)))
    }

    /// Puts into a plan what the scripts told. A circuit without a part of it is another circuit, so none is given then.
    pub fn tell(&self, entry: &str, plan: &mut Plan) -> Result<(), EngineError> {
        self.answered()?;
        for (path, came) in self.all() {
            match came {
                Ok(built) => {
                    let about = |told: &String| if path == entry { told.clone() } else { format!("“{path}”: {told}") };
                    plan.warnings.extend(built.told.iter().map(about));
                    plan.echoes.extend(built.printed.iter().cloned());
                }
                Err(error) => plan.errors.push(format!("“{path}”: {error}")),
            }
        }
        if let Some(why) = self.failed() {
            plan.circuits = vec![crate::electronics::open::refused(&why)];
        }
        Ok(())
    }
}

/// Without scripts there is nothing to say of them.
#[cfg(not(feature = "scripts"))]
impl Scripts {
    pub fn layer(&self, _path: &str, _files: &Recorder) -> String {
        String::new()
    }

    pub fn starts(&self, _entry: &str, _files: &Recorder) -> Result<(), EngineError> {
        Ok(())
    }

    pub fn all_hold(&self) -> Result<(), EngineError> {
        self.stop.check()
    }

    pub fn answered(&self) -> Result<(), EngineError> {
        Ok(())
    }

    pub fn tell(&self, _entry: &str, _plan: &mut Plan) -> Result<(), EngineError> {
        Ok(())
    }
}
