---
taucad-ui: patch
---

A list pushed as a drawer page paints no surface of its own: `DrawerPushPage` makes any command inside it transparent, so its rows' cards sit on `--drawer-ground` as a drawer's do (Mobile UI Policy, Rule 5). `ComboBoxResponsive`'s page no longer sets this itself.
