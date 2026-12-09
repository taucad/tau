---
viewer: patch
workbench-panes: patch
---

Touch rows that are their own control. Under a coarse pointer, a Parameters boolean row is one `switch` that fills the row and draws the switch's look at its end (`ParametersBoolean`'s new `isRowControl`), so the drawn control is the 44 px touch row. The Model tree's section headers are 44 px touch rows, a part's button draws the 44 px row beside its 80 px preview at phone width, its last action keeps its 4 px of reach inside the list, and a short pane keeps a part row whole before the Properties section. Nothing changes under a fine pointer.
