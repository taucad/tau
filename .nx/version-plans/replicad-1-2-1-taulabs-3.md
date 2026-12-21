---
replicad: patch
---

Use `@taulabs/replicad` 1.2.1-taulabs.3 from npm's `next` tag. Its seam keys `new Sketch`, `new CompoundSketch`, `new Sketches` and `new Drawing`, logs the clauses called on a finder instance (`finderClauseLog`, `releaseFinderClauseLog`), hands the kernel step of `drawParametricFunction` and `sketchParametricFunction` to the cache, and counts a change made through a routed setter (`Sketch.baseFace`, `defaultOrigin`, `defaultDirection`, `WrappingObj.wrapped`). With it, a trace replays models that use them instead of refusing them with `parity-unavailable`.
