---
slicer: patch
wgsl: patch
---

Slice a WGSL field in the colour its `material` gives it. The slicer reads a primitive's vertex colours (`COLOR_0`, as a meshed field carries its material) per triangle, times the base colour: a single colour prints as that filament, not the GLB's white base, and colours that change across one solid print as one filament in the colour of most of the surface, with the existing warning, which now names at most eight colours. The `cad-wgsl` skill says a field can be measured with GeoSpec, summarised by `evaluate_model`, and sliced for printing.
