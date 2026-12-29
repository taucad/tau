//! The app's ordering rules, as pure transitions.
//!
//! Everything here takes a state and an event and returns the next state and one
//! effect. The app runs these functions as they are, and `proofs/` checks the same
//! source with Kani, for every state and event rather than for examples. Put a rule
//! here when getting its order wrong would show stale geometry, lose an edit or
//! resurrect a session. The module has no dependencies so the prover can read it.
//!
//! Each family of rules has its own file here, and its proofs a file of the same name in `proofs/src/`.

mod adjust;
mod agents;
mod away;
mod beat;
mod behind;
mod builds;
mod choice;
mod closing;
mod columns;
mod command;
mod context;
mod credit;
mod dictate;
mod field_run;
mod follow;
mod gather;
mod github;
mod glide;
mod glow;
mod install;
mod kernel;
mod link;
pub(crate) mod linkage;
mod listing;
mod send;
mod memory;
mod merging;
mod notice;
mod offer;
mod partners;
mod question;
mod model_memory;
mod placing;
mod recall;
mod refusal;
mod remember;
mod replay;
mod room;
mod saving;
pub mod scene;
mod sessions;
mod shade;
mod sharpness;
mod sign_in;
mod spacing;
mod spin;
mod storage;
mod study;
mod style;
mod table;
mod talk;
mod tap;
mod trial;
mod turns;
mod visit;

pub use adjust::*;
pub use agents::*;
pub use away::*;
pub use beat::*;
pub use behind::*;
pub use builds::*;
pub use choice::*;
pub use closing::*;
pub use columns::*;
pub use command::*;
pub use context::*;
pub use credit::*;
pub use dictate::*;
pub use field_run::*;
pub use follow::*;
pub use gather::*;
pub use github::*;
pub use glide::*;
pub use glow::*;
pub use install::*;
pub use kernel::*;
pub use link::*;
pub use listing::*;
pub use send::*;
pub use memory::*;
pub use merging::*;
pub use notice::*;
pub use offer::*;
pub use partners::*;
pub use question::*;
pub use model_memory::*;
pub use placing::*;
pub use recall::*;
pub use refusal::*;
pub use remember::*;
pub use replay::*;
pub use room::*;
pub use saving::*;
pub use sessions::*;
pub use shade::*;
pub use sharpness::*;
pub use sign_in::*;
pub use spacing::*;
pub use spin::*;
pub use storage::*;
pub use study::*;
pub use style::*;
pub use table::*;
pub use talk::*;
pub use tap::*;
pub use trial::*;
pub use turns::*;
pub use visit::*;
