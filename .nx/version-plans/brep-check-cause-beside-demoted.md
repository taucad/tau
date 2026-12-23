---
brep-table-core: patch
brep-lift-core: patch
---

`checkArrivedTable` in `@taucad/brep-lift-core/check` now demotes a parameter whose own word is wrong even when a parameter demoted earlier changed in the same build and moved a trim or a pose. Before, that difference hid it, and the parameter stayed on the program lane until it changed alone. `compareOutputs` in `@taucad/brep-table-core` names those words in the new `attributed` field of its answer.
