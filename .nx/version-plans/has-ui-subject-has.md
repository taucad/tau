---
taucad-ui: patch
---

A change inside an input group, field, sidebar row, toast or phone drawer list no longer restyles everything around it in Chromium: no `@taucad/ui` rule styles an element through a `:has()` that tests another one. Each now tests its own siblings or its own box and hands its children a custom property (app styling performance, S1). The layouts are unchanged, with one fix: a lit row in a virtualized phone list now drops the hairline above it, as a row in any other phone list does.

`keyHintRowClassName` (`@taucad/ui/components/key-shortcut`) is new: a row that holds a `reveal='row'` shortcut hint carries it so the hint shows while the row holds keyboard focus. `SidebarMenuItem` carries it already.
