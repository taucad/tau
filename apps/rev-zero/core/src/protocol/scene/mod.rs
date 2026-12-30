//! The live scene's history, and who may change it: the core that everything else of the scene rests on.
//!
//! A scene is what a line of events says. A change gives registers values, a mark says how often changes were undone
//! or redone, and nothing is ever taken out. What a view shows, Undo, Redo, going back and taking an alternative in
//! are all worked out from that line. `specs/scene-lean` proves the laws for any number of events, `specs/scene`
//! checks the orders in which people and agents can meet, and `proofs/src/scene/` proves this source.
//!
//! On one device the events a view shows form one line: each follows the one before it. So a version is named by its
//! newest event, and the order of the events is the line itself. Nothing here merges two lines. That is for the day
//! scenes are shared between devices, and an event has room for it: it carries its depth and its view.
//!
//! Registers and values are type parameters. The app uses [`Register`] and [`Value`]; the rules only compare them.
//!
//! Nothing here reads a disk, draws a random name or works out a hash. The owner hands those in: a [`Past`] that finds
//! older events, fresh names, and a function from an event to its address.

mod build;
mod commit;
mod display;
mod drafts;
mod event;
mod heir;
mod history;
mod index;
mod landmarks;
#[cfg(not(kani))]
mod list {
    /// A list. The proofs put one of a fixed size in its place, `proofs/src/scene/list.rs`, because a list that
    /// grows costs the prover more than the rules themselves.
    pub type List<T> = Vec<T>;
}
#[cfg(kani)]
#[path = "../../../proofs/src/scene/list.rs"]
mod list;
mod present;
mod resume;
mod rights;
mod step;
mod surface;
mod types;
mod views;

pub use build::*;
pub use commit::*;
pub use display::*;
pub use drafts::*;
pub use event::*;
pub use heir::*;
pub use history::*;
pub use index::*;
pub use landmarks::*;
pub use list::List;
pub use present::*;
pub use resume::*;
pub use rights::*;
pub use step::*;
pub use surface::*;
pub use types::*;
pub use views::*;
