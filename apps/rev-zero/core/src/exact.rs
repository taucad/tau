//! Models of exact shapes, in TypeScript: two kernels build the same scripts.
//!
//! The model itself says which. A file that names none is Replicad's, so a model never changes hands because of a setting
//! (`protocol::maker`). Nothing here decides: `protocol::maker` reads the name, and this passes the model on.

use std::time::Instant;

use crate::claims::exactly::Skin;
use crate::engine::{EngineError, ExportFormat};
use crate::inspect::{Depth, Measured};
use crate::kernel::{ExactShape, Identity, Input, Kernel, Plan, Stop};
use crate::kernel_news;
use crate::protocol::maker::{Maker, named};
use crate::second::{self, PATIENCE, SecondOpinion, Volume};
use crate::replicad::Replicad;
use crate::scripted;
use crate::solidgrad::SolidGrad;
use crate::source::Parameter;
use crate::values::{ModelFacts, RuleNow};

#[derive(Default)]
pub(crate) struct Exact {
    replicad: Replicad,
    solidgrad: SolidGrad,
}

impl Exact {
    /// One that knows nothing of what the app made before, as after a new start.
    pub fn alone() -> Self {
        Self { replicad: Replicad::alone(), solidgrad: SolidGrad::default() }
    }

    fn maker(&self, input: &Input<'_>) -> Result<&dyn Kernel, EngineError> {
        Ok(match Self::named(input)? {
            Maker::Replicad => &self.replicad,
            Maker::SolidGrad => &self.solidgrad,
        })
    }

    fn volumes(&self, maker: Maker, input: &Input<'_>, stop: &Stop) -> Result<Vec<Volume>, EngineError> {
        match maker {
            Maker::Replicad => self.replicad.volumes(input, stop),
            Maker::SolidGrad => self.solidgrad.volumes(input, stop),
        }
    }

    fn named(input: &Input<'_>) -> Result<Maker, EngineError> {
        named(input.text()?.as_bytes()).map_err(|()| {
            EngineError::Source {
                line: 1,
                reason: "The model names a kernel that Rev0 does not have. It can be replicad or solidgrad".to_owned(),
            }
        })
    }
}

impl Kernel for Exact {
    fn identity(&self) -> Identity {
        Identity { id: "exact", version: "Replicad mended 3 and SolidGrad" }
    }

    fn extensions(&self) -> &'static [&'static str] {
        self.replicad.extensions()
    }

    fn parameters(&self, text: &str) -> Vec<Parameter> {
        self.replicad.parameters(text)
    }

    fn controls(&self, input: &Input<'_>) -> Result<Vec<Parameter>, EngineError> {
        self.replicad.controls(input)
    }

    fn facts(&self, input: &Input<'_>) -> Result<ModelFacts, EngineError> {
        self.maker(input)?.facts(input)
    }

    fn rules(&self, input: &Input<'_>) -> Result<Vec<RuleNow>, EngineError> {
        self.maker(input)?.rules(input)
    }

    fn plan(&self, input: &Input<'_>, stop: &Stop) -> Result<Plan, EngineError> {
        self.maker(input)?.plan(input, stop)
    }

    fn export(&self, input: &Input<'_>, format: ExportFormat, stop: &Stop) -> Result<Vec<u8>, EngineError> {
        self.maker(input)?.export(input, format, stop)
    }

    fn measure(&self, input: &Input<'_>, depth: Depth<'_>, stop: &Stop) -> Result<Measured, EngineError> {
        self.maker(input)?.measure(input, depth, stop)
    }

    fn exact(&self, input: &Input<'_>, look: &mut dyn FnMut(&Skin) -> bool, stop: &Stop) -> Result<ExactShape, EngineError> {
        self.maker(input)?.exact(input, look, stop)
    }

    fn ask(&self, input: &Input<'_>, about: &str, stop: &Stop) -> Result<Vec<String>, EngineError> {
        // The question has no kernel of its own.
        self.maker(&Input { path: about, ..*input })?.ask(input, about, stop)
    }

    fn second_opinion(&self, input: &Input<'_>, stop: &Stop) -> Result<SecondOpinion, EngineError> {
        let first = Self::named(input)?;
        let second = match first {
            Maker::Replicad => Maker::SolidGrad,
            Maker::SolidGrad => Maker::Replicad,
        };
        if scripted::has_measure(input)? {
            // Both build the sizes that its wishes led to, and those are only known once it was built.
            self.maker(input)?.plan(input, stop)?;
        }
        let usual = self.volumes(first, input, stop)?;
        let began = Instant::now();
        let other = match self.volumes(second, input, &stop.within(PATIENCE)) {
            Err(EngineError::Cancelled) => {
                stop.check()?;
                Err(format!("It took longer than {} seconds", PATIENCE.as_secs()))
            }
            made => made.map_err(|error| error.to_string()),
        };
        kernel_news::took("Volumes by the other kernel", began.elapsed());
        Ok(second::compare([first, second], usual, other))
    }

    fn trim(&self, bytes: usize) {
        self.replicad.trim(bytes);
        self.solidgrad.trim(bytes);
    }

    fn clear(&self) {
        self.replicad.clear();
        self.solidgrad.clear();
    }
}
