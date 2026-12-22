---
brep-table-core: patch
---

`intersectRay` finds every crossing of a ray with a Bézier-set face (kind 7). It used to start Newton's method from a 12 × 12 grid of flat triangles, and missed crossings on patches narrower than the sag of their own curve over one grid cell, such as a thread's ribbon: the ray then reported the face behind. It now subdivides each patch, dropping a piece only when its poles show that the ray cannot meet it, so nothing depends on a starting point. The cost is about the same.
