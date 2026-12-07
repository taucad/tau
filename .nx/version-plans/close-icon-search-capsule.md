---
taucad-ui: minor
viewer: patch
workbench-panes: patch
---

`CloseIcon` (`@taucad/ui/components/close-icon`) is the one × every Close, chip remove and search clear draws: the UI sprite's `x`, its two strokes one path, so a translucent stroke has no darker knot where they cross (Mobile UI Policy, OP30). It is a Lucide icon with Lucide's `lucide-x` class, and the dialog, sheet, drawer, dropdown, combobox, toast, copy, colour picker and search clear controls draw it in place of Lucide's two-path `X`. Below `md` `SearchInput` is the capsule at either control size (Rule 3, OP33); from `md` up it keeps the field's corner. The viewer's section chip and the workbench panes' Close and remove controls draw the same glyph.
