// Changed for Rev0, as README.md beside `src` says.
use std::fmt;

pub type Result<T> = std::result::Result<T, Error>;

/// Why a shape was refused. Nothing here is recovered from by guessing.
#[derive(Clone, Debug, PartialEq)]
pub enum Error {
    /// Two surfaces are tangent, coincident or too close to it to decide.
    Tangent { at: [f64; 3] },
    /// A vertex, edge or test point lies on a boundary within tolerance.
    Touching { what: &'static str, at: [f64; 3] },
    /// A solver or consistency check failed.
    Inconsistent(&'static str),
    /// A dimension is outside its valid range.
    InvalidInput(&'static str),
    /// Nobody wants the answer any more, as `stopping` was told.
    Stopped,
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Tangent { at } => write!(f, "surfaces are tangent or coincident near {at:.6?}"),
            Error::Touching { what, at } => write!(f, "{what} within tolerance near {at:.6?}"),
            Error::Inconsistent(why) => write!(f, "consistency check failed: {why}"),
            Error::InvalidInput(why) => write!(f, "invalid input: {why}"),
            Error::Stopped => write!(f, "nobody waits for this any more"),
        }
    }
}

impl std::error::Error for Error {}
