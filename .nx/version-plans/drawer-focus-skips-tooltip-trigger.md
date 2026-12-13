---
taucad-ui: patch
---

A responsive menu's phone drawer no longer puts its opening focus on a tooltip trigger, so the tooltip waits for the person's own tap, hover or keyboard focus. `TooltipTrigger` now carries `data-tooltip-trigger`, which an `asChild` child's own `data-slot` cannot replace. `useIsDropdownMenuDrawer` is exported from the new `@taucad/ui/hooks/dropdown-menu-drawer` subpath, so content among a menu's items that is not a row can keep out of the drawer's row form.
