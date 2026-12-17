---
viewer: minor
---

Start a bounded field's rays where a cone prepass proves the space in front of them empty.

- Before each trace of a field with `distance.quality: 'bound'`, the presenter runs a two-level prepass: one ray per 16-pixel tile, then one per 4-pixel tile. Each writes how far no ray of its tile can meet the surface, and the trace starts its march there. The prepass evaluates the field only inside `bounds`, applies `distance.stepScale` exactly as the march does, treats an orthographic camera's tiles as cylinders, and leaves section cuts and an eye inside the bounds box drawn as before. The picture is the same. On the bracket and lampshade fixtures, field evaluations fall to 0.49 to 0.69 of the plain march at 320 x 240.
- A field without a distance bound never runs the prepass. The new presenter option `conePrepass` (default `fieldConePrepass`, `true`) turns it off. The frame budget never changes it.
- The generated `tau_trace` takes a `tStart` argument after `tFar`, and the generated source has a new `cone` entry (`tau_cone`).
- The field bench compares the `presenter` and `cone` variants. `runFieldBench` takes `variants`, and each report row, pipeline row and skip entry names its variant. The debug route reads a `variants` query parameter.
