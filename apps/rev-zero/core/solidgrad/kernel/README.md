# A fixed copy of solidgrad-kernel

This is the geometry core of [SolidGrad](https://github.com/lassiiter/solidgrad), `crates/solidgrad-kernel` at revision `3d8de71` (version 0.11.0), under the Apache License 2.0. `LICENSE` and `NOTICE` are its own, and the Licences screen of the app lists both.

Nothing in `src` is changed. Left out are its `tests` and `examples`; `Cargo.toml` is written out in full, because the original takes values from its workspace. Rev0's own code is one folder up.

To bring in a newer one, copy `src`, `LICENSE` and `NOTICE` over these, compare `Cargo.toml`, write the new revision here and in `core/src/solidgrad.rs`, and build the Replicad examples with both kernels to compare their volumes.
