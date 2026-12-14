---
image: patch
---

Renders use nanoraster 0.11.3, which keeps an explicit near clip plane once the model reaches the camera plane, so a capture whose camera is inside the model (a close zoom) no longer cuts away the model's nearest part. A fixed perspective camera without `clipping` now takes the viewer's clip planes for the scene's bounds, as bounds-framed and viewer cameras already did; the pose is kept. Captures whose camera stands outside the model keep their bytes, so the transcoder version is unchanged.
