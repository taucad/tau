---
taucad-ui: patch
viewer: patch
workbench-panes: patch
---

A touch tablet at desktop width (`md` up under a coarse pointer, such as an iPad) keeps the desktop's density. Sizes that grew to a 44 px pitch now stay close to desktop, and hit areas extend invisibly to fill the room, meeting WCAG 2.5.8 (AA).

- `@taucad/ui`: a `SidebarMenuButton` row is 32 px on the list's 2 px gap, with the desktop radius and insets, and its tap fills the 34 px pitch. `SidebarMenu` and `SidebarMenuSub` no longer widen their gaps, and a `SidebarMenuAction` reaches the row pitch.
- `@taucad/viewer`: the viewer bar keeps its desktop height and draws its tools 8 px apart (16 before), each with a 36 px tap.
- `@taucad/workbench-panes`: a Dockview tab strip is 40 px (45 before) and pane search fields are 32 px (40 before). A viewer under 20rem wide draws its two header rows cleanly: the project actions start the upper row and the workbench control ends it, with a full-width hairline under each row.
