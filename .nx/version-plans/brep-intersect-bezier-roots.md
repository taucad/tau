---
brep-table-core: patch
---

`intersectRay` no longer loses hits on Bézier-set faces (kind 7) that are narrower than the sag of their own curve, such as a thread's ribbon: the ray used to report the face behind. It searched each patch by Newton's method from a 12 × 12 grid of flat triangles. It now subdivides the patch and drops a piece only when its poles show that the ray cannot meet it, or that it runs along the ray. A ray that holds a curve of such a face, other than a parameter line, can leave the first hit undecided: `intersectRay` then throws a `RangeError` that names the face, unless a nearer hit settles it.
