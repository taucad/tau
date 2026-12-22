---
tscircuit: minor
---

A board draws again after an edit without redoing what the edit left alone: each distinct part is modelled once and placed, so moving a part, renaming it or changing its value builds no model, and an undo builds nothing. A changed value no longer builds the board again. Parts of one kind share one mesh in the board's GLB, each mesh primitive names its geometry in `extras.tau.digest`, and each node says what it shows in `extras.tau.id`. The picture is unchanged. Kernel version 1.24.13.
