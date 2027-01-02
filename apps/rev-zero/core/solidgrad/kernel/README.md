# Our copy of solidgrad-kernel

This is the geometry core of [SolidGrad](https://github.com/lassiiter/solidgrad), `crates/solidgrad-kernel` at revision `81c6c22` (version 0.11.0), under the Apache License 2.0. `LICENSE` and `NOTICE` are its own, and the Licences screen of the app lists both. Left out are its `tests` and `examples`; `Cargo.toml` is written out in full, because the original takes values from its workspace. Rev0's own code is one folder up.

## What we changed

Only how long it takes, when it stops, and how fine its triangles are. A file with a change says so in its first line.

| File                                | Change                                                                                                                                                                                                                |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `spread.rs`, `stop.rs`              | New. Work on many parts at once on every processor, and giving up half way.                                                                                                                                           |
| `boolean.rs`, `loft.rs`, `blend.rs` | Pairs of faces, edges against faces, and the surfaces and joints of blends are worked out at once. Each comes from what was there before, so the result is the same on any number of processors.                      |
| `intersect.rs`                      | Looks for a place where two surfaces touch only where their normals can agree, and again only once the box is a quarter of the size. `between` follows a curve whose two ends are known. A path remembers its places. |
| `blend.rs`                          | A joint is followed from end to end first, and searched for only if that fails. Lengths along a path take fewer points. What only rates need is left out without rates.                                               |
| `spline.rs`                         | The search for a closest point goes along a side it would leave by, and ends where that leads out. Control points of a part are worked out without repeating divisions.                                               |
| `overlap.rs`, `path.rs`             | The check that a sweep does not meet itself remembers each stretch, and compares few points before it looks for folds.                                                                                                |
| `mesh.rs`, `patch.rs`               | `mesh_each` takes a number of sides for each surface. No work on rates without rates. Normals are remembered.                                                                                                         |

## To bring in a newer one

Copy `src`, `LICENSE` and `NOTICE` over these and compare `Cargo.toml`. Make the changes above again where its authors have not. Then:

1. Put `src` into a copy of the original repository and run `cargo test --release -p solidgrad-kernel` there. All of its tests have to pass. They take about seven minutes.
2. Write the new revision here and in `core/src/solidgrad.rs`. Raise the number after `Rev0` there whenever a shape or its triangles change.
3. Build the Replicad examples with both kernels to compare their volumes (`core/examples/kernel_trial.rs`).
