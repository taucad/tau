---
occt-core: minor
replicad: minor
opencascade: minor
build123d: minor
smlib: minor
smlibpy: minor
jscad: minor
manifold: minor
openrscad: minor
---

Views now mesh at the `high` tessellation preset by default, the same preset exports already use. Before, the viewer, `evaluate_model` and `screenshot` meshed at `medium`, so a curved surface could show facets and ridges that were only a coarse display mesh, not a fault in the model. A request or a saved kernel setting that names a preset or explicit tolerances is unchanged; only a view that leaves `tessellation` out moves.

- `@taucad/occt-core`: `occtQualityRenderOptionSchema` defaults `tessellation` to `high` (D/8000, 12°) instead of `medium` (D/2000, 20°). replicad, opencascade, smlib and smlibpy take their render default from it, and build123d falls back to `high` too.
- jscad: a model now evaluates at 64 segments per circular primitive that passes none (the `high` preset), instead of JSCAD's own 32, and a view defaults to `high`. A default view or export uses the evaluated parts; only another preset, `medium` included, runs the model again. A `segments` passed to a primitive is the model's own and stays.
- manifold: a view defaults to `high`, the same diagonal-derived circular detail as the OCCT kernels.
- openrscad: a view that leaves `tessellation` out still keeps a script's own `$fn`, `$fa` and `$fs`; where the script sets none, it meshes at `high`.

A default view of a curved model has more triangles than before: about four times as many for the OCCT kernels and manifold, and twice as many for jscad. Pick `medium` or `low` for a quicker look at a heavy model.

Every one of these kernels changes its version (replicad 1.7.0, opencascade 1.5.0, smlib 1.3.0, jscad 1.3.0, manifold 1.4.0, build123d `tessellation3`, smlibpy and openrscad `tessellation2`). The version keys each cached entry, so meshes a durable compute store kept at the old `medium` default stop matching and regenerate at `high`; cached builds regenerate once too.
