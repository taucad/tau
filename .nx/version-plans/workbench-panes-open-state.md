---
workbench-panes: patch
---

`PaneButton` keeps its hover fill and shows the open ring while the menu or popover it opens is open, keyed on ARIA rather than `data-state` (Mobile UI Policy, Rule 8), so a pane button that is also a tooltip trigger stays lit. It is a touch host (`touch-target`): under a coarse pointer it is `position: relative` with a decorative `::after` that grows only by the reach its bar gives it. Inside a `ControlSurface` it takes that surface's phone size, shape and look, as a `Button` does; from `md` up under a fine pointer nothing changes. A `PaneviewHeader` row lights while any trigger inside it is open (`has-trigger-open:`), a popover or select as well as a menu.
