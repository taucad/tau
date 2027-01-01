---
brep-lift-core: patch
replicad: patch
---

Parameters of Replicad models that offset a drawing can drive a drag exactly. `Drawing.offset(distance)` has a rule for one closed outline of lines and arcs with round joins, inward and outward: a corner that opens gets an arc, and a corner between two lines that closes ends at their crossing. A side or an arc that comes to nothing, a corner too slight for the library, a distance that comes to zero and an outline that would cross itself send the drag to the kernel. Several outlines at once, a closing corner beside an arc, free-form sides, and `miter` and `bevel` joins still go to the kernel too.
