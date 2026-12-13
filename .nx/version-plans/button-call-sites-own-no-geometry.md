---
taucad-ui: patch
viewer: patch
workbench-panes: patch
agent-plugin: patch
---

Button call sites take their geometry from the size table instead of classes. A child icon's size is the Button's `glyph` (or the size's default) rather than a `size-*` class on the icon; `size='icon-sm'` is written `icon-dense`; a 24 px or 28 px button's patched `rounded-sm` or `rounded-xs` comes from its size; `rounded-full` is `shape='round'`; an `xs` button patched to 28 px is `size='dense'`. `ModifiedIndicator` and the workbench tab's close glyph use `nestedActionClass`, and the parameter tree's remove action and the section chip's remove action are `Button variant='nested'`. `DrawerAction` is `size='icon'` under its own 44 px circle. `SidebarMenuButton size='disclosure'` sits on the nav labels' edge (38 px in, 44 under a coarse pointer from `md` up, 50 on a phone).

Visible changes: a parameter tree row's remove action, the section chip's remove action and Add section draw the 24 px and 28 px radius steps (`rounded-xs`, `rounded-sm`) and the nested focus fill; the explorer list rows draw `rounded-xs`.
