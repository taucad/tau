---
taucad-ui: patch
---

`DrawerContent` paints its own fill, under the grabber row, a sticky `DrawerBar` and `DrawerPinnedBottom`, from one CSS variable, `--drawer-surface`, which defaults to the drawer ground (`--drawer-ground`). A site whose content paints a surface of its own sets `[--drawer-surface:...]` on `DrawerContent`, so the grabber row and the pinned slot take that surface instead of a grey band of the ground. Drawers that set nothing look as before.
