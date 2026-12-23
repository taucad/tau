---
brep-table-core: patch
brep-lift-core: patch
---

The headless core of a parameter drag. `applyOutputs(table, outputs, plan)` in `@taucad/brep-table-core` writes one step of a word program into the artifact's own table, in the table's own `f32` rounding, recomputes the derived boxes of the faces that changed, and returns the word ranges to upload with the changed faces and instances. It takes only `program` plans, and a step it cannot draw throws and leaves the table as it was. `compareOutputs` compares what a program draws with a table a kernel built: surfaces and trims, not raw words, so a plane's origin moved inside the plane, a cylinder's moved along its axis, or a pose baked into a part's records is no difference. The faces of a part are compared as a set: a kernel may list them in another order, start a loop at another corner, run it the other way round or put a corner on a straight edge, and the answer says so (`relisted`). Faces that do not pair one to one are a difference, whatever the structure signatures say.

`@taucad/brep-lift-core/check` adds the host's check. `checkArrivedTable(previous, changed, table)` compares the previous program with a newly arrived table and names the parameters to demote; a parameter already demoted takes no other with it. `addDemotions` and `applyDemotions` keep them in a mask, by structure signature, that a host applies before `planPreview`. An artifact's bytes never change.
