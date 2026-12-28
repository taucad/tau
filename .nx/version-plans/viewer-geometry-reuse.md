---
viewer: minor
---

When a new GLB replaces the presented one, the viewer keeps the geometry, and its GPU buffers, of every mesh primitive whose `extras.tau.digest` and data are unchanged. Moving a part or changing a finish then uploads only what differs. A file that carries no digests, and any result while a section view is armed, loads in full as before.
