//! Circuits: the model of one, how it is read and written, and what is worked out from it.
//!
//! Nothing here decides: it names the files. What proved functions read is `protocol/circuit.rs`, and the rules over it are
//! in `protocol/wiring.rs` and `protocol/wiring_rules.rs`. A finished board (`electric/board.rs`) is another reader's.

mod islands;
mod joined;
mod keys;
mod model;
mod names;
mod placing;
mod plugged;
mod program;
mod usd;

pub use crate::protocol::{wiring, wiring_rules};
pub use islands::*;
pub use joined::*;
pub use keys::*;
pub use model::*;
pub use placing::*;
pub use plugged::*;

/// The plain types, and the laws of each part.
pub mod circuit {
    pub use crate::protocol::circuit::*;
}
