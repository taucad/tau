---
taucad-ui: minor
viewer: patch
---

A field of view drag in the viewer's settings moves the camera on every step again and writes the view record once, when the drag is released. With a host's view commands each step used to write the record and wait for its publication before the camera moved, so the drag felt heavy. An abandoned drag or a refused write puts the camera back on the saved angle. `MenuSliderItem` (and `DropdownMenuSliderItem`, `ContextMenuSliderItem`) take optional `onValueCommit` and `onValueCancel`: with them `onValueChange` previews a drag and `onValueCommit` receives the released, typed or stepped value once. Without them nothing changes.
