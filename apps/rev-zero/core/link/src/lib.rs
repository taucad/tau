//! What the app and a board have in common: a program as a table, and the frames that go between them.
//!
//! The app and the board's own program are built from this one crate, so both work out the same bits and what is proved is
//! what runs on each. It knows nothing of the model of a circuit, and has no standard library because a board has none.
//!
//! The proofs read these files by path (`core/proofs/src/lib.rs`), so one names another as `super::`, not `crate::`.

#![no_std]

pub mod app;
pub mod board;
pub mod frame;
pub mod hmac;
pub mod session;
pub mod table;
pub mod take;
pub mod uf2;
