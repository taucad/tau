---
replicad: patch
---

A Replicad GLB counts each edge group in XYZ scalars, as its `xyz-scalars-v1` unit says. The kernel wrote replicad's own vertex counts under that unit, so the viewer dropped every B-rep edge of a Replicad mesh. The kernel version moves to 1.10.0, so cached renders with the old counts are not reused.
