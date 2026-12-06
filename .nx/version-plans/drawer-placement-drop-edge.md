---
taucad-ui: minor
---

Breaking: `DrawerContent`'s `placement` no longer accepts `'edge'`. A bottom drawer is `'floating'` (the default) or `'docked'`, and its snaps are the primitive's unless the site passes `snapPoints` or `fit='content'`. A consumer who passed `placement='edge'` for the earlier full-width geometry passes `placement='docked'` (full width on the bottom safe area, concentric top corners) and keeps its sizing with one more change: `fit='content'` to size the drawer to its content (capped below the top safe area), or its own `snapPoints` to keep site snaps. With neither, the drawer opens at 50%. `data-placement` is now always set on a drawer's content.
