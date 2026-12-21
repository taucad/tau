---
taucad-ui: minor
---

`ComboBoxPinnedRows` pins rows to the top or bottom edge of a command list while its other rows scroll, and keeps the keyboard's lit row clear of them through the list's scroll padding. `ComboBoxResponsive` uses it in a desktop popover: a sub-view's Back stays under the search field, and a level's footer (its sub-view triggers, such as "More kernels", then its actions) stays at its foot. A phone sheet lays the same rows out in the flow. A dropdown menu's sub-view keeps its Back at the top as it scrolls. `ComboBoxActionGroups` drops `isPinned` and `ref`: wrap the groups in `ComboBoxPinnedRows` to pin them.
