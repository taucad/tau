---
taucad-ui: patch
viewer: patch
workbench-panes: patch
---

Under a coarse pointer, a `Switch` inside an element marked `data-switch-row` takes that whole row as its target: its hit strip fills the row (the nearest positioned ancestor), so a tap anywhere on the row lands on the switch itself; the row's other controls sit above it. The switch keeps its drawn size, and a fine pointer is unchanged.

The Parameters pane's boolean rows use it, and the "Inferred unit" hint button reaches a 44 px target on a phone. In the Model tree, a part row's Hide, Isolate and actions buttons are 36 px circles with 44 px targets on a phone (the actions button now follows the pane's surface), and the weight footer's Missing control is a round chip with a 44 px target under a coarse pointer. Desktop under a fine pointer is unchanged.
