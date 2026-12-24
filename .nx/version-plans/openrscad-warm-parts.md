---
openrscad: minor
geometry-core: patch
---

Use `@taulabs/openrscad-engine` 0.11.0-beta.6. A slider change on an OpenSCAD model now rebuilds only the parts it reaches: a chess set went from 2.0 s to 0.26 s, a sampled vase from 2.9 s to 0.17 s and a storage grid from 340 ms to 22 ms, with the same surfaces. A grid of holes is cut exactly; before, some of them could come out as a wrong solid. Flat faces have fewer triangles. A preview no longer measures the model's volume and area, which nothing showed. `markClosedGlbMeshesSingleSided` reads a GLB's own buffers instead of parsing it into a document first.
