---
taucad-ui: patch
workbench-panes: patch
---

A row's description now starts where its title starts, never under its icon. `@taucad/ui/components/row-label` exports `RowLabel`, the one label for a row with an icon, a title and a description: the icon takes the first column and the title and description share the second, in a desktop menu, a picker and a phone drawer, where the divider above the row starts at the same text edge. `DropdownMenuSwitchItem` and `SwitchRow` draw it, and the Share pane's "Share with" picker now uses it.
