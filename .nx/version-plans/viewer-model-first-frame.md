---
viewer: minor
---

Report a model's first frame. `GltfMesh` sends graphics `gltfFirstFrame` with the moment it submitted a committed model's first frame, and graphics holds it in context as `modelFrameAt`, so a host can time the model's first presented frame without the presentation's telemetry, which may wait for section topology. Nothing else changes.
