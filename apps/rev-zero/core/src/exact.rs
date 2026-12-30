//! Models of exact shapes, in TypeScript: two kernels build the same scripts.
//!
//! The model itself says which. A file that names none is Replicad's, so a model never changes hands because of a setting
//! (`protocol::maker`). Nothing here decides: `protocol::maker` reads the name, and this passes the model on.

use crate::engine::{EngineError, ExportFormat};
use crate::inspect::Measured;
use crate::kernel::{Identity, Input, Kernel, Plan, Stop};
use crate::protocol::maker::{Maker, named};
use crate::replicad::Replicad;
use crate::solidgrad::SolidGrad;
use crate::source::Parameter;

#[derive(Default)]
pub(crate) struct Exact {
    replicad: Replicad,
    solidgrad: SolidGrad,
}

impl Exact {
    fn maker(&self, input: &Input<'_>) -> Result<&dyn Kernel, EngineError> {
        match named(input.text()?.as_bytes()) {
            Ok(Maker::Replicad) => Ok(&self.replicad),
            Ok(Maker::SolidGrad) => Ok(&self.solidgrad),
            Err(()) => Err(EngineError::Source {
                line: 1,
                reason: "The model names a kernel that Rev0 does not have. It can be replicad or solidgrad".to_owned(),
            }),
        }
    }
}

impl Kernel for Exact {
    fn identity(&self) -> Identity {
        Identity { id: "exact", version: "Replicad and SolidGrad" }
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

    fn plan(&self, input: &Input<'_>, stop: &Stop) -> Result<Plan, EngineError> {
        self.maker(input)?.plan(input, stop)
    }

    fn export(&self, input: &Input<'_>, format: ExportFormat, stop: &Stop) -> Result<Vec<u8>, EngineError> {
        self.maker(input)?.export(input, format, stop)
    }

    fn measure(&self, input: &Input<'_>, most: usize, stop: &Stop) -> Result<Measured, EngineError> {
        self.maker(input)?.measure(input, most, stop)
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
