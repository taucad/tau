---
workbench-panes: minor
viewer: minor
---

`@taucad/workbench-panes/paneview/pane-header-slots` lets a pane hand its header to a host header: the host wraps the pane in `PaneHeaderSlots` and renders a `PaneHeaderSlot` named `title` or `end` where it docks the pane; the pane hands content over with `PaneHeaderFill`, draws its title control with `PaneHeaderTitle` (in the host's `renderTitle` style) and drops its own header while `useIsPaneHeaderHosted()` is true. Without a rendered slot nothing changes.

`ParametersPane` under such a host shows one entry with no section header: Reset (always rendered, disabled while the active group holds no values) and ⋯ (expand or collapse all, the parameter group, the entry actions) go to the `end` slot as one grouped pill, and with several units a unit picker becomes the `title`. `ParameterGroupSelector` takes an optional controlled `isOpen`/`onOpenChange` and a custom trigger.
