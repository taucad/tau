---
brep-lift-core: patch
replicad: patch
---

Parameters of Replicad models with chamfers can drive a drag exactly. `Shape.chamfer(distance, finder?)` has rules for the plane between two flat walls, the cone between a flat face and a cylinder or cone, chains of edges round an outline, and the plane at a corner of three chosen edges, on extrusions, solids of revolution and their booleans, and `EdgeFinder.ofCurveType` has a rule for `LINE` and `CIRCLE`. Each comes with guards: a chamfer with no room, an edge that changes sides of a clause, and another face that reaches the chamfer send the drag to the kernel. Two distances, a distance with an angle, and a chamfer between two curved faces still go to the kernel, and so do a shell after a chamfer and a second blend that could take a chamfer's own edges.

Where the blends of two walls meet at a corner, the room for a fillet or chamfer now counts the edges that cross there, up to √2 times the distance from the corner. Before, a drag could be drawn for a fillet that the kernel cannot build.

A corner of a solid next to a fillet or chamfer that replaced one of the solid's own walls is now placed by that wall, so such models no longer lose their parameters to a coincidence at the base.

A fillet or chamfer on an extrusion also drives a drag when the solid is moved, turned or mirrored after it.
