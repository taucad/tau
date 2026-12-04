---
taucad-ui: minor
---

Phone drawers, sheets and dialogs follow the Mobile UI Policy. Desktop draws nothing differently.

- **Floating sheets.** A bottom `DrawerContent` floats by default (`placement='floating'`): at its 50% snap and below it sits 8px in from the sides and bottom with 44px bottom corners. At its full snap it reaches the screen edges. `placement='docked'` keeps a square, edge-to-edge sheet, and `placement='edge'` keeps the previous drawer.
- **Owned snaps.** A bottom drawer whose site passes no `snapPoints` owns its snaps. It opens at 50%. It reaches full only when its content overflows the 50% box, which it measures on open and while its content resizes. A nested drawer inherits the reach of the drawer it opens from. A release from full that leaves less than half of the 50% height on screen closes the drawer instead of stopping at 50%. A site that passes `snapPoints` keeps them unchanged.
- **The grabber is a button.** A drawer that can reach full draws its grabber as a 44px "Expand" / "Collapse" button that toggles 50% and full by tap, Enter or Space. A drawer that only reaches 50% draws no button. Drawers with `handleOnly` or site snaps keep the `Drawer height` slider.
- **`DrawerPinnedBottom`** (new). Pins a footer, such as a composer, to the drawer's visible bottom at every snap. There is one per `DrawerContent`; it throws outside one.
- **`DropdownMenu` is a drawer on phones.** `isResponsive` now defaults to `true`, so under md a menu opens as a drawer titled by `DropdownMenuContent`'s `drawerTitle` ("Options" by default), with no `menu` role. Pass `isResponsive={false}` to keep the Radix menu at every width.
- **Push navigation in pickers.** A `ComboBoxResponsive` drawer always heads with a `DrawerBar`: Close at the start (Back in a sub-view) and the centred title. Sub-views push in place inside the drawer, and the header's Back returns one level at any depth. Rows sit in cards, the list fills the drawer's full height, and a touch-opened picker highlights no row until an arrow key moves.
- **Dialog chrome.** On phones, `DialogContent`'s Close and the buttons in `DialogFooter` and `AlertDialogFooter` are 44px chrome capsules (`surface='chrome'`).
- **Touch rows.** `min-h-touch-row` (`--spacing-touch-row`) is now `--touch-target` (44px, was 40px). `MenuSliderItem` keeps 36px under a fine pointer. A switch row's description drops its 80% opacity so it reaches contrast.
- `DrawerReach` is exported.
