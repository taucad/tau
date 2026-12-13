---
taucad-ui: minor
viewer: minor
workbench-panes: minor
---

A picker's closing rows ("Add models", "Connect a folder…", "Manage locations…", a recovery row) are rows of the shared list: `ComboBoxResponsive` takes `actions`, groups of `ComboBoxAction` rows (an id, a label, an optional icon, `onSelect`, `isDisabled`), and draws them after the choices at the list's first level. On a phone each group is a drawer card of standard rows, 16px below the card before it, with the choices' row height, padding and type and the icon in the row's icon slot, in place of bare lines under the card. On a desktop each group is the menu's closing band under a divider, pinned under the choices while a long list scrolls, and the lit row stops above it. The arrows and Enter now reach the actions; a search hides them, as it hides the rows that open sub-views.

Breaking: `ComboBoxResponsive`'s `footer` slot is removed. Pass the rows as `actions`; a picker no longer draws its own row, band or button below the list.
