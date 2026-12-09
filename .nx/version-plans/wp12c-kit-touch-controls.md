---
taucad-ui: patch
---

The kit's remaining controls take the phone treatment of the Mobile UI Policy; from `md` up under a fine pointer nothing changes.

- **`Calendar`**: below `md` a day and the month buttons are the 36px control size (`--control-size`) and draw a circle.
- **`Toaster`**: a toast's action and cancel buttons are `floating` capsules, 36px at phone width and growing with a wrapped label; the toast's gaps and its close button give each a reach toward 44px under a coarse pointer.
- **`ActionsRow`**, **`StringColorPicker`**: their bars use `touch-gap-*`, so each control reaches across the gap under a coarse pointer. The colour field is 36px with 16px text below `md`, and its swatch stays a rectangle on every surface.
- **`WaitIndicator`**: Retry is a `content` chip (24px, stand-in fill under a coarse pointer).
- **`BreadcrumbLink`**: under a coarse pointer its hit area grows toward 44px.
- **`CoachMark`**: its content starts with no control surface, as an overlay does, so the anchor's surface never styles the tip's buttons.
- **`CopyButton`**: unchanged; it takes the surrounding `ControlSurface` like every `Button`.
