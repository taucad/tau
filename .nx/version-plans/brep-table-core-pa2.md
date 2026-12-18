---
brep-table-core: minor
---

`@taucad/brep-table-core` writes and reads the parametric artifact. `writeParametricArtifact` wraps a table from `writeFaceTable` in the `TPA0` container of `tau.parametric/0`, with the slots, structural parameters, word program, outputs and guards appended as host-only program sections, and validates the result before it returns it. `readParametricArtifact` validates the nested table (V1 to V15), then the capability rules, slots and reasons, the program and guards (through `@taucad/scalar-core`'s validators), the outputs' targets and duplicates, and the output and section-byte caps. `TracedArtifact`, `TableArtifact`, `AnchorsArtifact`, `ArtifactOutput` and the `ARTIFACT_`, `OUTPUT_` and `SLOT_REASON_UNKNOWN` codes (`artifactIssueCodes`) are exported. The package now depends on `@taucad/scalar-core`.

Rule V15 tests a trim curve's extent instead of its control polygon, so an approximated trim tangent to its face's boundary is accepted, and the issue names the curve. Rule V10 refuses an arc whose sweep exceeds one turn (`TABLE_CURVE_INVALID`). The face boxes of cylinders, cones, spheres, tori and `revgen` faces are bounded exactly along each part axis instead of by the mapped corners of their local box, and strict V8 accepts a written box up to one `f32` rounding step inside the recomputed box.
