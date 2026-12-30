//! Reading STEP files as exact solids.
//!
//! A STEP file lists faces, each with a surface and with loops of edges. Here an edge is
//! where two surfaces meet, so the curves of the file only say which part of that is
//! meant. Edges are found again on the surfaces, and corners where three surfaces meet.
//!
//! - `file` reads the records, `path` the curves and `form` the surfaces.
//! - `body` makes a solid of one shell or more.
//! - `parts` finds the solids of a file, with their names, units and places.

mod body;
mod file;
mod form;
mod parts;
mod path;

pub use parts::{list_step, read_solid, read_step, Listed, Part};

use crate::error::Error;
use std::fmt;

/// Why a STEP file, or one solid in it, could not be read.
#[derive(Clone, Debug, PartialEq)]
pub struct ReadError {
    /// The entity it is about, by its number in the file.
    pub entity: Option<u64>,
    pub why: String,
}

pub(crate) type ReadResult<T> = Result<T, ReadError>;

fn fail<T>(entity: Option<u64>, why: impl Into<String>) -> ReadResult<T> {
    let why = why.into();
    Err(ReadError { entity, why })
}

/// An error of the core, with the entity that it is about.
fn about<T>(entity: u64, found: Result<T, Error>) -> ReadResult<T> {
    found.or_else(|e| fail(Some(entity), e.to_string()))
}

impl fmt::Display for ReadError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self.entity {
            Some(id) => write!(f, "{} (entity #{id})", self.why),
            None => write!(f, "{}", self.why),
        }
    }
}

impl std::error::Error for ReadError {}
