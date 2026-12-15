---
viewer: minor
---

`CadViewer` draws a field artifact (`model/vnd.tau.field+json`) on WebGPU. The field's WGSL module is ray-marched inside a proxy box that writes depth and normals into the scene pass, so a field sits correctly behind and in front of meshes in perspective and orthographic views. Parameter and clock changes for the same module update uniforms without a new shader or pipeline; a changed module compiles off screen and replaces the old one when it is ready.

On WebGL the viewer shows a status message instead of drawing, and a media type with no viewer now shows "No viewer is available" in the pane. Fields are not yet picked, sectioned or ground-shadowed.

`@taucad/viewer` now depends on `@taucad/field-core`.
