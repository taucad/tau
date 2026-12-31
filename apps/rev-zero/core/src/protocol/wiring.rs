//! What touches what in a circuit, whether it is wired as meant, and which metals are worked out together.
//!
//! Empty until package ELC-W1 writes `sets`, `meant`, `all_laws` and `islands` over the plain types of `circuit.rs`. A metal
//! is held when it is the ground, or when a law of sort `Hold` ties it to a held one. An island is the metals that are not
//! held and that laws of sort `Edge` lie between, whatever a switch's state. Proved in `proofs/src/wiring.rs`.
