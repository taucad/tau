---
viewer: patch
---

Picking and the hover and selection emphasis of a field read the field's retained G-buffer instead of marching it again. A hovered and selected field no longer marches its module in the pick pass and in each emphasis pass; only the trace pass and the section cap probes contain the module. Picked points and emphasis coverage are unchanged.
