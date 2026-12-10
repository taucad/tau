---
taucad-ui: minor
workbench-panes: minor
---

A handle-only drawer's header drags the drawer again from anywhere on it, its controls included. `DrawerGrabStrip` replaces the `drawerGrabStrip` props object: wrap a sheet's header in it and a drag that starts on the header, on Close, Back, the title or an action as on the space between them, moves the drawer on vaul's own drag, while a tap that does not move past the 8 px tap slop still activates the control; the click of a press that dragged is swallowed. The header takes no touch pan (`touch-action: none`), so under a page that scrolls the browser no longer claims a touch on it for a pan and cancels the drag after its first move. It is vaul's handle laid out as `display: contents`, so the header keeps its box and stays in the accessibility tree, and it renders its children alone outside a drawer. A pushed page's `DrawerBar` header in a docked handle-only sheet is one. The grabber's target no longer reaches down over a grab strip; `--drawer-handle-reach` stays 0 unless a site sets it. Under a page pushed over a docked pane, a grab strip's header is covered as the rest of the pane is: inert and transparent.

`PaneHeaderFill` wraps what a pane hands to a host header in a `DrawerGrabStrip`, so a portaled action in a drawer header drags the drawer as the header's own controls do.
