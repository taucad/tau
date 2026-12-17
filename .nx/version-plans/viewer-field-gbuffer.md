---
viewer: patch
---

A field is marched once per state instead of on every frame. A trace pass marches the module once per pixel of its bounds' screen rectangle into a retained G-buffer (ray distance, normal, roughness and metallic, colour and hit kind), and the proxy box in the scene pass resolves depth, normal and colour from it with Tau's lighting unchanged. A frame that changes nothing the trace reads, such as a hover, selection or gizmo highlight, draws no trace pass; a camera, slot, clock, section or placement change draws one. A slot write still creates no shader module, pipeline, texture or render target.
