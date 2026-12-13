---
taucad-ui: minor
---

A page pushed inside a drawer returns focus to the control that opened it however it closes (Back, Escape, a sub-view then Back, or a choice), unless what was chosen moved focus on.

- `DrawerPushPage` takes `returnFocus`, the control that opened it, read at the close. Without it the page keeps returning focus to what held focus as it opened, which a tap does not always give: iOS Safari focuses no button it taps. `ComboBoxResponsive` and the responsive `DropdownMenu` pass their triggers.
- Under a page pushed over a docked pane, the pane's content is inert and transparent instead of `visibility: hidden`. Its descendants no longer inherit a hidden visibility, so one with a visibility transition (a composer's collapse) no longer refuses focus for a frame after the page closes, which had left focus on `<body>`.
- `ComboBoxResponsive` no longer calls `onClose` when its pushed page is dismissed: the page returns focus to its trigger. The popover and the drawer call it as before.
- On a touch screen a `TooltipTrigger` opens its tooltip on focus only when the focus is visible (a keyboard's), so focus handed back after a tap shows no tooltip. Fine pointers are unchanged.
