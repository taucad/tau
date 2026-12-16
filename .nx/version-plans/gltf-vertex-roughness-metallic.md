---
viewer: minor
---

Shade a glTF surface with per-vertex roughness and metallic when its primitive carries the `_TAU_ROUGHNESS_METALLIC` attribute (two floats, written by the field mesher beside `COLOR_0`), on the WebGL and WebGPU renderers; a surface without it keeps its material factors.
