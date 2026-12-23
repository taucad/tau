---
viewer: minor
brep-table-core: minor
---

A large BRep table no longer holds the page while it loads. A table over 256 KiB is validated, planned and packed in a worker, and its blocks go to the GPU in slices before the table takes the place of the one on screen. Smaller tables load on the page as before, in the commit that brought them. The worker starts with the first table the viewer is given, while its canvas starts. Where no worker can start, or one says nothing for ten seconds, large tables are loaded in slices on the page.

- **`@taucad/viewer/graphics/three/materials/brep-table-check`** (new): `checkArrivedBrepTable()` runs `checkArrivedTable` of `@taucad/brep-lift-core/check` in the same worker, from the bytes of the two artifacts.
- **`@taucad/brep-table-core/validated`** (new): `openValidatedFaceTable()` opens a table that was validated in another thread. It checks nothing; every other reader validates.
