---
taucad-ui: minor
---

A picker or menu opened from a docked bottom drawer (`DrawerContent placement='docked'`) on a phone now pushes a page inside that drawer, as it already did inside a floating one, and no longer stacks a second drawer on top. `ComboBoxResponsive`, the responsive `DropdownMenu` and `DrawerPushPage` all follow: `usePushPageHost()` returns a host inside every bottom drawer.

In a docked drawer on its site's snaps (a workbench pane) the page covers the visible sheet from under the grabber to the screen's bottom and follows the sheet as it moves between snaps. The content under it stays mounted and laid out, so a scrolled thread, a draft and focus come back as they were on Back or Escape. Where only the grabber drags the sheet (`handleOnly`), the pushed page's header is a grab strip like the pane's header.

Breaking: a site that relied on a picker opening its own drawer from a docked pane passes `isNested={false}` to `ComboBoxResponsive`.
