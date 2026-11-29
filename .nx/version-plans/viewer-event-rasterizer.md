---
viewer: minor
---

Viewer events now say whether the renderer rasterizes in hardware or software. Each event carries `rasterizer` (`hardware`, `software`, or `unknown` when the adapter names no rasterizer) once a renderer exists, and a new `renderer-created` event names the page's first renderer. Every subscriber receives it exactly once, also one that subscribes after it, so a host can count viewer sessions by backend and rasterizer. The render tier gains `rasterizerReported`, false when the renderer named no rasterizer; the tier still runs the hardware features then.

`first-frame` and `context-lost` events, and the `renderer.presentation` span, are now labelled with the backend of the renderer the page created. A first frame used to carry the mesh's material family, and a lost WebGL 2 context came through the node renderer's device-loss callback. Both said `webgpu` on the node renderer's WebGL 2 backend too, so WebGL first frames and context losses were reported as WebGPU.
