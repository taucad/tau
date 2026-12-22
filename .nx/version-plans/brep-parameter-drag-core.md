---
brep-table-core: patch
brep-lift-core: patch
---

The headless core of a parameter drag. `applyOutputs(table, outputs, plan)` in `@taucad/brep-table-core` writes one step of a word program into the artifact's own table, in the table's own `f32` rounding, recomputes the derived boxes of the faces that changed, and returns the word ranges to upload with the changed faces and instances. `compareOutputs` compares what a program draws with a table a kernel built: surfaces and trims, not raw words, so a plane's origin moved inside the plane or a pose baked into a part's records is no difference.

`@taucad/brep-lift-core/check` adds the host's check. `checkArrivedTable(previous, changed, table)` compares the previous program with a newly arrived table and names the parameters to demote. `addDemotions` and `applyDemotions` keep them in a mask, by structure signature, that a host applies before `planPreview`. An artifact's bytes never change.
