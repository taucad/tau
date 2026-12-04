---
viewer: minor
---

Viewer events now say whether the renderer rasterizes in hardware or software. Each event carries `rasterizer` (`hardware`, `software`, or `unknown` when the adapter names no rasterizer) once a renderer exists, and a new `renderer-created` event names the page's first renderer. Every subscriber receives it exactly once, also one that subscribes after it, so a host can count viewer sessions by backend and rasterizer.

`first-frame` and `context-lost` events, and the `renderer.presentation` span, are now labelled with the backend of the renderer the page created. A first frame used to carry the mesh's material family, and a lost WebGL 2 context came through the node renderer's device-loss callback. Both said `webgpu` on the node renderer's WebGL 2 backend too, so WebGL first frames and context losses were reported as WebGPU.

Breaking:

- `RenderTier` has a new required field, `rasterizerReported`: false when the renderer named no rasterizer, or only empty identity strings, and the tier then runs the hardware features. A `RenderTier` literal must set it; `hardwareRenderTier()` sets it to true.
