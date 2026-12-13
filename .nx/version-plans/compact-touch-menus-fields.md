---
taucad-ui: patch
viewer: patch
workbench-panes: patch
---

A touch tablet at desktop width (`md` up under a coarse pointer, such as an iPad) now keeps the desktop's density in menus and fields too, as it does in the sidebar and pane headers. Phones and the fine-pointer desktop are unchanged.

- `@taucad/ui`: a menu, dropdown or command row (`menuItemVariants`) is the 32px compact row (44px before), and a page or sheet `SearchInput` (`controlSize='chrome'`) keeps the desktop's 32px field with its 16px text (44px before).
- `@taucad/viewer`: `parameterFieldDensityClass` sets the parameter field height once for a pane body: 24px with a mouse, 36px on a phone and 28px on a touch tablet (40px before); a parameter switch row is 32px there (44px before), and a viewer settings number row keeps its 36px.
- `@taucad/workbench-panes`: the Kinematics pane takes `parameterFieldDensityClass`, and the parameter group selector's fields are 28px on a touch tablet (40px before).
