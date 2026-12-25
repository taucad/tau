---
tscircuit: minor
---

A board draws again after an edit without redoing what the edit left alone: each distinct part is modelled once and placed, so moving a part, renaming it or changing its value builds no model, and an undo builds nothing. The board itself is built from pieces, each a group of copper features that shape each other's mask, a drill or a run of silkscreen: an edit builds the pieces it touches, and another mask colour builds none. A changed value no longer builds the board again. The schematic is drawn again only after an edit that reaches it, not when a part is moved on the board, and a board is routed again only when what is to be routed has changed. Parts of one kind share one mesh in the board's GLB, each mesh primitive names its geometry in `extras.tau.digest`, and each node says what it shows in `extras.tau.id`. The picture is unchanged. Kernel version 1.24.13.
