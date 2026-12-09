---
viewer: patch
---

A presentation's first frame is sent as the model's (`gltfFirstFrame`, and so the open's _model rendered_ mark) only when the presentation draws geometry: a result with no surface and no line draws the empty scene and sends nothing, and the next model that draws geometry sends it.
