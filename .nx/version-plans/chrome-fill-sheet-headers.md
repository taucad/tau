---
taucad-ui: patch
viewer: patch
workbench-panes: patch
---

At phone width, every chrome control fills with the page's background (`--chrome-fill`), so a drawer that repaints its own ground no longer shows that grey through its header's circles and capsules. Chrome controls inside a sheet header (`DrawerBar`, or any element marked `data-sheet-header`) now cast the sheet's soft shadow.
