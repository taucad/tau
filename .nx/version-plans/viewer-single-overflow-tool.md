---
viewer: patch
---

A viewer bar that leaves out exactly one tool now draws that tool's own button (its glyph, name, tooltip, shortcut and state) at the line's end in place of the ⋯ "More tools" trigger, on a phone and in a narrow desktop pane alike; ⋯ appears only for two or more tools. `ViewerToolRow` gains the optional `isBusy`, `tooltip` and `shortcut` its button shows.
