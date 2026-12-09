---
taucad-ui: minor
---

`DrawerContent`'s `placement` takes `'docked'` or `'floating'` only: the interim `'edge'` value, added earlier in this release while the drawers migrated and never published, is gone. A bottom drawer's snaps are the primitive's unless the site passes `snapPoints` or `fit='content'`; with neither it opens at 50%. A full-width drawer that sized itself passes `placement='docked'` with `fit='content'` (sized to its content, capped below the top safe area) or its own `snapPoints`. `data-placement` is always set on a drawer's content.
