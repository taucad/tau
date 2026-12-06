---
taucad-ui: minor
---

`ComboBoxResponsive` takes rich rows, and a responsive picker or menu opened inside a sheet pushes a page in it instead of stacking a second drawer.

- **Rich rows (`groups`)**: a second form of `ComboBoxResponsive` takes `groups` of data rows (`ComboBoxGroup`, `ComboBoxRow`) and `value` as the selected row's `value`; groups and views are told apart by `key`. A row has a title, an optional description line, a badge (`neutral` or `warning`), a leading icon or avatar and one trailing slot: a check, a value with its badge before it (and an optional view it opens), a ⋯ button that opens its own groups, or a chevron that opens a `ComboBoxView`. A group has an optional label above its card and a footnote below it. The flat `groupedItems` form is unchanged. `ComboBoxRowContent` renders one row for other lists.
- **Views at any depth**: a chevron or value row pushes its view in the same popover, drawer or page; Back steps up one level. A row that only opens a view does not count toward the `'auto'` search threshold and is never a search match; its view's rows are, under the view's title.
- **Push pages**: on a phone, `ComboBoxResponsive` and `DropdownMenu` opened inside a `floating` `DrawerContent` render as a page of that drawer (`DrawerPushPage`): its content is hidden while the page shows, Back and Escape step back, and choosing closes the page with focus back on the trigger. Pages stack: a picker opened from a page pushes another. Inside a `docked` drawer they still open their own drawer. `isNested={false}` keeps a picker's own drawer.
- **Push hosts**: `usePushPageHostState`, `PushPageHostProvider`, `usePushPageHost` and `pushPageHostClass` (from `view-stack`) let a surface other than a drawer host pages, such as a settings page. A host can keep a page open on a choice and offer a Close.
- **Header end control**: `DropdownMenuContent` takes `drawerHeaderEnd`, a control at the end of its phone drawer's header (a reset); Close then moves to the start and the title is centred.
