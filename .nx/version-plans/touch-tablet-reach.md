---
taucad-ui: patch
viewer: patch
---

On a touch tablet (`md` up under a coarse pointer) more controls take a 44 px tap that never covers a neighbour (Mobile UI Policy, Rule 1). Under a fine pointer nothing changes.

- `SidebarRail` is not drawn under a coarse pointer: the invisible resize handle covered the trailing edge of the sidebar's rows and footer controls, and a tap there toggled the sidebar.
- `SidebarMenu` and `SidebarMenuButton` take the touch row metrics (a 36 px row, 8 px apart, reaching 4 px) from `md` up under a coarse pointer in any container, not only inside a `Sidebar`, so a sidebar menu in a dialog gets them too.
- `SidebarMenuSub` keeps the 44 px row pitch under touch, and its first row sits one gap below its parent row.
- `DialogContent`'s close control reaches 8 px into its corner, a 44 px tap for the 28 px control.
- The viewer toolbar's line widens its gap to 16 px with 8 px of reach above and below its 28 px tools, and Fullscreen takes the line's reach.
