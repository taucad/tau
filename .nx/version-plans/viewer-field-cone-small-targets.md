---
viewer: patch
---

Keep the cone prepass sound on targets smaller than a tile and at wide fields of view.

- Tiles take their centre and corner rays from the extent clipped to the target, and a cone whose corners are not within a right angle of its centre proves nothing: `tau_cone` returns a start of 0 there.
- The field bench checks Stop before each variant's load and each row, and the debug route refuses unknown or empty `variants` names before the bench runs.
