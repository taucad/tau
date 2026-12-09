---
taucad-ui: patch
workbench-panes: patch
---

A responsive menu that opens as a page of a drawer now calls its content's `onCloseAutoFocus` when the page closes, once the content under it shows again, as the popover and the drawer already did; the page then returns focus to the trigger only if focus is lost. An item that creates what takes focus next (a new file's name field) can move focus there from a pushed menu page too.

The Parameters pane under a host header (a phone drawer) hands one ⋯ to the header's end slot instead of a Reset and ⋯ pill: Reset parameters is the menu's first item, still listed and disabled while the active group holds no values. The drawer bar's end keeps ⋯ and the filter toggle, so the title stays on its centre line.
