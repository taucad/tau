---
runtime: patch
---

A document's display mesh is now keyed by the evaluate options its build ran with, as the kernel received them. A document updated or reopened with another evaluate option, such as PicoVoxel's or PicoGK's `meshAdaptivity`, rebuilt under the new options but could be served the previous options' mesh from a mesh cache; it now meshes the new build, and an unchanged option still reuses its cached mesh.
