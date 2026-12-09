---
taucad-ui: patch
viewer: patch
workbench-panes: patch
---

A `docked` drawer on the workbench's `[0.5, 1]` snaps closes in one release past the midpoint between 50% and closed, or on a downward fling, as an owned full-reach drawer does, and a `DrawerPinnedBottom` slot that mounts after its drawer takes its lift at once.

On a phone, Viewer settings opens as a drawer whose Model, Viewport and Rendering sections are `DrawerGroup` cards, with its one "Reset viewer settings" as a 36 px circle in the drawer header's end slot, always rendered and disabled while every setting has its default; desktop keeps the reset row at the end of the menu.

A Dockview header action whose menu or popover is open keeps its open fill and ring instead of being cleared to transparent.
