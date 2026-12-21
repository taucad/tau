---
viewer: patch
workbench-panes: patch
---

Board inspect follows the board on screen and the latest selection.

- **`@taucad/viewer`**: a PCB drawing with no source file gets an interaction unit of its own, so its document is read and hover, selection and net highlight work. A view of one board finds parts and highlights a net's copper on that board only, and names a layer from the stack of the board its feature is on, where two boards reuse a layer id. The pointer takes a second click as a step to the next object only at the same spot, takes no click from a press that travelled past the slop and came back, and starts its hover and click memory afresh for a new drawing or unit. A rounded rect pad's outline keeps its corner radius. A slotted pad hole reads `width × height`. `ElectricalLookup` holds `layersByBoard` and `firstBoard` instead of `layers`; `electricalBoardOf`, `electricalPadBoard`, `electricalDisplayedBoard` and `electricalLayerName` are exported, and `electricalComponentAt` takes an optional `board`.
- **`@taucad/workbench-panes`**: Properties has one target: a part newly selected in another model takes it from a board, which takes it back on its own next selection or highlight, and the board's part reads with the board's own file and preview. A board with nets but no placed parts lists its Nets.
