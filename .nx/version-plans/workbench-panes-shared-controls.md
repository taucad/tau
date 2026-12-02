---
workbench-panes: patch
---

The panes' hand-built controls now use the shared `@taucad/ui` components: part rows, part thumbnails, pane headers and workbench tabs are `ButtonBase`; row and header actions are `Button variant='nested'`; menu rows are `MenuItemButton`; the file and part breadcrumbs, missing-part rows, the parameter group trigger and the platform-internals toggle are `Button`; the kinematics limit warning and loop glyph are `InfoTooltip`. Names, roles, focus order and keyboard behaviour are unchanged.
