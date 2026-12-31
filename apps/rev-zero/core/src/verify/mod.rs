//! The checklist of a project: what was found for each test, and how every part stands with it.
//!
//! Nothing here decides: the rules are in `protocol/verify.rs`, with their proofs, and in `specs/verify/Checklist.lean`. This
//! keeps the results on the disk and hands the rules what they ask for. The tests of a circuit are in [`circuit`].
//!
//! The checks can also be a file beside the model, as USD ([`layer`]) or as JSON ([`json`]). What such a file says came out is
//! a report and never evidence ([`file`]). A report of a study that is shared has a file with its whole record ([`shared`]).

mod circuit;
mod file;
mod json;
mod layer;
mod list;
mod names;
mod record;
mod run;
mod shared;
mod tell;

pub(crate) use circuit::on_assumed;
pub use file::{
    ChecksFault, ChecksFile, SaidResult, TestAsks, TestSaid, WrittenTest, checks_asked, checks_by_name, checks_report,
};
pub use json::{checks_from_json, checks_to_json};
pub use layer::{checks_from_usd, checks_over_model, checks_to_usd};
pub use list::{AskedStudy, NamedMesh, TestPiece, mesh_name, needed_tests, tested_parts};
pub use record::*;
pub use run::{DrawnPiece, study_result};
pub use shared::{StudyRecord, study_record, study_record_from_json};
pub use tell::*;
