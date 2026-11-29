---
viewer: minor
---

Viewer events now say whether the renderer rasterizes in hardware or software. Each event carries `rasterizer` (`hardware` or `software`, from the render tier) once a renderer exists, and a new `renderer-created` event is sent once per page for the first renderer a host sees, so a host can count viewer sessions by backend and rasterizer.

A `first-frame` event is now labelled with the backend of the renderer the page created. It used to carry the mesh's material family, which is `webgpu` on the node renderer's WebGL 2 backend too, so a first frame drawn on WebGL was reported as WebGPU.
