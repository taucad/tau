//! What came out of a study.

use super::{StudyBound, StudyUnit};
use crate::protocol::StudyMet;

/// The answer to a study. There is none without a [`StudyCheck`].
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct StudyOutcome {
    /// The name of what it answers, as [`crate::StudyRun`] compares it. A result under another name is an older one.
    pub study: u64,
    /// The most telling first.
    pub findings: Vec<StudyFinding>,
    /// The fields belong to the points of each part's mesh after it was cut until no side is longer than this, in
    /// millimetres. A flat face has only its corners otherwise, and could not show what happens between them.
    pub longest: f64,
    pub fields: Vec<StudyField>,
    pub check: StudyCheck,
    /// What came out that no number says, in sentences: it breaks, or how often it can be loaded.
    pub found: Vec<String>,
    /// What was taken for granted, in sentences: a material nobody chose, a load that is spread evenly.
    pub assumed: Vec<String>,
}

/// One number of an answer. It is never shown without its unit, and never without how far off it can be.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct StudyFinding {
    /// A word such as `bend`, as a study puts limits on it.
    pub name: String,
    /// The mix of loads it is of. `None` when there is one only.
    pub mix: Option<String>,
    pub value: f64,
    pub unit: StudyUnit,
    pub off: StudyOff,
    /// Between which two numbers it goes to and fro, such as the drag of a stream that never settles. Then the person sees
    /// both and never `value` alone, and a limit is kept only when all of the range keeps it.
    pub range: Option<StudyRange>,
    /// Between which two numbers the truth is, which is what a limit is compared with, now and whenever the limit changes.
    /// `None` when nobody knows, and then no limit is kept or broken. The person reads `off` and `range`.
    pub sure: Option<StudyRange>,
    /// Where on the model, in millimetres.
    pub at: Option<StudySpot>,
    pub limit: Option<StudyAgainst>,
}

/// How far off a number can be, as shares of it: 0.05 is 5%. `None` when nobody knows, which the person is told.
#[derive(uniffi::Record, Clone, Copy, Debug, PartialEq)]
pub struct StudyOff {
    /// Between this answer and the exact one on this grid. Proved where [`StudyCheck::off`] is given, and an
    /// estimate where not.
    pub solver: Option<f64>,
    /// Between this grid and an endlessly fine one. An estimate.
    pub grid: Option<f64>,
}

impl StudyOff {
    /// Both together, when both are known.
    pub fn whole(self) -> Option<f64> {
        Some(self.solver? + self.grid?)
    }
}

#[derive(uniffi::Record, Clone, Copy, Debug, PartialEq)]
pub struct StudyRange {
    pub lowest: f64,
    pub highest: f64,
}

#[derive(uniffi::Record, Clone, Copy, Debug, PartialEq)]
pub struct StudySpot {
    pub x: f64,
    pub y: f64,
    pub z: f64,
}

/// A limit, and whether it is kept.
#[derive(uniffi::Record, Clone, Copy, Debug, PartialEq)]
pub struct StudyAgainst {
    pub bound: StudyBound,
    pub value: f64,
    pub met: StudyMet,
}

/// Values all over the model, to colour it with. Numbers are little-endian `f32`, as in [`crate::PartMesh`].
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct StudyField {
    /// A word such as `stress`.
    pub name: String,
    pub mix: Option<String>,
    pub unit: StudyUnit,
    /// Where the scale of colours ends, when a few spots are far above the rest. `None` for the highest value.
    pub top: Option<f64>,
    /// Moments that follow each other. 1 when nothing changes. Every list below has one after the other.
    pub frames: u32,
    /// For each placed part of the drawing, in its order. Two copies of one mesh have values of their own.
    pub parts: Vec<StudyPartField>,
    /// The values inside, for a cut, or round the model for a flow.
    pub inside: Option<StudyInside>,
}

#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct StudyPartField {
    /// One value for each point of the part's mesh, cut as `longest` says. Empty for a part that the study does not look at.
    pub on_surface: Vec<u8>,
    /// How far each point moves, in millimetres of the model: x, y and z. `None` when nothing does.
    pub moves: Option<Vec<u8>>,
}

/// Values on a grid of equal cubes.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct StudyInside {
    /// Cubes along x, y and z.
    pub across: u32,
    pub deep: u32,
    pub high: u32,
    /// The side of a cube, and the low corner of the grid, in millimetres of the model.
    pub side: f64,
    pub origin: StudySpot,
    /// How the grid's own axes are turned in the model, about `origin`. `None` when they are the model's.
    pub turn: Option<StudyTurn>,
    /// One for each cube, x first and z last. Not a number where there is nothing.
    pub values: Vec<u8>,
}

/// A rotation as a quaternion of length 1.
#[derive(uniffi::Record, Clone, Copy, Debug, PartialEq)]
pub struct StudyTurn {
    pub x: f64,
    pub y: f64,
    pub z: f64,
    pub w: f64,
}

/// What a small, proved check says of an answer, whoever worked it out.
#[derive(uniffi::Record, Clone, Copy, Debug, PartialEq)]
pub struct StudyCheck {
    /// What goes in less what comes out, as a share of what goes in.
    pub imbalance: f64,
    /// What is left of the load that the answer does not account for, as a share of it.
    pub residual: f64,
    /// How far the answer can be from the exact one on this grid, as a share. `None` when there is no proof for this kind.
    pub off: Option<f64>,
    /// Steps the solver took. 0 when answers that were kept were enough.
    pub steps: u32,
}
