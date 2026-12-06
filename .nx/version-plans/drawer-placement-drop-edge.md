---
taucad-ui: minor
---

Breaking: `DrawerContent`'s `placement` no longer accepts `'edge'`. A bottom drawer is `'floating'` (the default) or `'docked'`, and its snaps are the primitive's unless the site passes `snapPoints`. A consumer that passed `placement='edge'` for the earlier full-width geometry with its own sizing passes `placement='docked'` (full width on the bottom safe area, concentric top corners); `data-placement` is now always set on a drawer's content.
