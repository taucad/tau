---
geometry-core: minor
---

`writeGlb` and `writeGltfJson` carry per-vertex colour and material. A `GlbPrimitive` takes optional `colors` (linear RGB per vertex in `[0, 1]`), written as `COLOR_0` (VEC3 float), and `roughnessMetallic` (roughness and metallic per vertex in `[0, 1]`), written as the custom attribute `_TAU_ROUGHNESS_METALLIC` (VEC2 float). With colours the material's base colour RGB is written white, keeping its alpha, so a viewer does not tint the colours twice; with roughness and metallic the material's factors are their means over the primitive. A primitive without either is written byte for byte as before.
