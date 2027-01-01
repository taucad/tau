---
brep-table-core: patch
replicad: patch
viewer: patch
---

A drag step whose faces are not sound goes to the kernel instead of the screen. `createDrawnCheck(table)` in `@taucad/brep-table-core` tests the faces that a step wrote, and `applyOutputs` takes it as a fourth argument: a trim outside its face's parameter box, two trims of a face that cross, a hole outside its outline or in another hole, two loops of a closed face that cross a whole turn apart, and two faces of a part that lie over each other on one plane, cylinder, cone, sphere or torus. Two solids that touch in the base and still do are no finding: their faces there look opposite ways, and no edge joins them. Two that slide over each other only during the drag are one. A finding throws a `RangeError` and leaves the table as it was, as a value that cannot be drawn does. Two trims that cross in the base, or a hole out of place there, are held against no step. The viewer's drag preview uses the check for every program that writes faces, and not for an estimate.

`unsoundSlots(artifact)` runs the check on the base table. The replicad kernel calls it when it assembles an artifact: a parameter that reaches two faces which lie over each other at the base is `first-order` with the reason `check-failed`, also where the lift said `at-base`, and where one step could write more than can be tested in about 1 ms, the parameters that write faces are `first-order` with `program-too-large`.
