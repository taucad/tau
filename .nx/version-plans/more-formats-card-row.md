---
taucad-ui: minor
viewer: minor
workbench-panes: minor
---

The Export pane's "More formats" is a sub-view of the format picker, opened from a row the shared list draws in a group of its own: on a phone a card of one drawer row under the formats' card, with the formats' row height, padding and type, and on a desktop a row under the formats that opens the less common formats in the same popover, with a Back row, in place of a second popover beside it. The row names a less common format once it is chosen.

New: a `ComboBoxSubView`'s `isSearchEnabled` takes any search setting (`false`, `true` or `'auto'`) and sets that view's own search in place of the picker's, so a long view can search under a short list that does not. It was `false` only.

Under a finger, opening a `ComboBoxResponsive` sub-view ("More formats", "More kernels") or stepping back from one no longer lights a row: the list holds no highlight until the keyboard moves it, as it does when it opens. The keyboard still lands on the view's first row and back on the row it left.
