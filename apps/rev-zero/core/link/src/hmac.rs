//! The proof of a frame: HMAC with SHA-256 over every byte before it, cut to 16 bytes.
//!
//! The proofs read this file and have no `sha2`, so what calls it stands behind `cfg(not(kani))`.
//!
//! Empty until package ELC-W8 writes it.
