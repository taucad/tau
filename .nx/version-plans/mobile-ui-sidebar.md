---
taucad-ui: minor
---

The sidebar follows the Mobile UI Policy (Rules 7, 9 and 11).

- Below `md` the sidebar is a push-reveal instead of a sheet: `SidebarInset` slides 82% of the viewport aside (`--sidebar-reveal-distance`), the sidebar is uncovered beneath it with square corners, and the page's 18% strip closes it. A drag follows the finger from the page's inline-start edge or back from the strip, and a fast flick decides by its direction. The layer is one modal region named "Sidebar" (`data-slot="sidebar"`, `data-mobile="true"`): the page is `inert` while it is open, Escape closes it, and focus returns to the trigger that opened it. Motion runs 500ms and stops under `prefers-reduced-motion`. The phone layer gets the `sheet` density.
- `SidebarMenuButton`, `SidebarMenuAction` and `SidebarGroupAction` take their touch geometry from `touch-target`: inside the sidebar a phone row draws 40px with the row text and an 18px glyph, a coarse pointer at `md` and up draws 36px, and the hit areas grow to the row's rhythm instead of `after:-inset-2`. `SidebarMenuItem` is a `group/key-hint`. `SidebarFooter` lays its controls out in a row on a phone, above the safe area.
- `SidebarTrigger` uses the `icon-sm` size; it no longer forces `size-7`.
- `KeyShortcut` takes `reveal: 'always' | 'row'`: `row` hides the hint until its `group/key-hint` row is hovered or holds keyboard focus. It forwards other attributes (such as `aria-hidden`) and renders `data-slot="key-shortcut"`.
- `SidebarMenuButton`'s `outline` variant is deprecated.
- `DrawerContent` takes `fit: 'snaps' | 'content'` (`snaps` by default, as before). With `content`, a bottom drawer owns no snaps: it is as tall as its content, never taller than the screen below its top safe area, and its list scrolls inside it, so every row is on screen at open. `DropdownMenuContent` forwards it to a responsive menu's drawer as `drawerFit`. The `DrawerFit` type is exported.
