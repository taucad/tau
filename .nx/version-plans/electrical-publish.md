---
electrical: minor
tscircuit: minor
---

`@taucad/electrical` is published to npm: the `TAU_electrical` version 1 contract (types, `admitElectrical`, `validateTauElectrical`, `serializeElectrical` and the SVG carrier's attribute names), with `zod` as a peer dependency.

`@taucad/tscircuit` now depends on `@taucad/electrical` instead of bundling a copy of it into its engine.
