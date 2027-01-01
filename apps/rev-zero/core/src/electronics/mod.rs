//! Circuits: the model of one, how it is read and written, and what is worked out from it.
//!
//! Nothing here decides: it names the files. What proved functions read is `protocol/circuit.rs`, and the rules over it are
//! in `protocol/wiring.rs` and `protocol/wiring_rules.rs`. A finished board (`electric/board.rs`) is another reader's.

mod bench;
mod connect;
pub mod driven;
pub mod faults;
pub mod inrush;
mod islands;
mod joined;
mod keys;
pub(crate) mod library;
pub(crate) mod look_up;
mod model;
pub(crate) mod names;
pub(crate) mod open;
pub mod parts;
mod pins;
mod placing;
mod plugged;
pub(crate) mod program;
pub mod steady;
mod steady_takes;
pub mod study;
mod usd;

pub use crate::protocol::{wiring, wiring_rules};
pub use bench::*;
pub use connect::*;
pub use islands::*;
pub use joined::*;
pub use keys::*;
pub use look_up::*;
pub use model::*;
pub(crate) use open::is_ours;
pub use open::{from_text, OpenCircuit, OpenCircuits, OpenRule};
pub use pins::rule_stands;
pub use placing::*;
pub use plugged::*;
pub use usd::Written;
#[cfg(feature = "scripts")]
pub(crate) use usd::prim_name;
pub use crate::protocol::library::Basis;

/// The plain types, and the laws of each part.
pub mod circuit {
    pub use crate::protocol::circuit::*;
}
