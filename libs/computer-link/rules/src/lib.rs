//! The rules that a device, the relay and a computer share when Rev0 uses a linked computer.
//!
//! Every rule is a pure step: a state and an event go in, a new state and what to do come out. Nothing here opens a
//! socket, reads a clock or allocates without a bound: time, random values and ids arrive as inputs. The app, the
//! relay and the connector each wrap these steps in a thin shell that does the I/O.
//!
//! Proved with Kani (`cargo kani`), one file of proofs for each file of rules, in `proofs/`. The order of events
//! between the three machines is modelled in `../specs` and checked with TLC.
#![no_std]

pub mod call;
pub mod counter;
pub mod devices;
pub mod frame;
pub mod gate;
pub mod ids;
pub mod lease;
pub mod log;
pub mod notice;
pub mod payer;
pub mod start;

#[cfg(kani)]
mod proofs;
