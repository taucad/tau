---
taucad-ui: minor
---

Shared pieces for controls that product code used to hand-build:

- New `ButtonBase` (`@taucad/ui/components/button-base`): an unstyled native button that owns behaviour only (`type='button'` by default, the shared focus outline, the disabled state, `asChild`), for a button that is itself a surface with its own content, such as a tree row, tile, tab or title bar. `buttonBaseClass` holds its classes.
- New `MenuItemButton` (`@taucad/ui/components/menu-item-button`): a full-width button that reads as a menu row, built on `ButtonBase` and `menuItemVariants` (`highlight` defaults to `selected`; `variant` and `inset` are passed through).
- `Button` gains `variant='nested'` (a small action inside a hovered or selected surface, on `nestedActionVariants`), `size='icon-2xs'` (16 px, 24 px under a coarse pointer) and `size='inline'` (a text action inside a sentence that inherits its font; with `variant='link'` it is always underlined).
- `Input` gains `variant='inline'` and exports `inputVariants`: an edit-in-place field with no border, background, shadow, radius or padding that takes its row's height. It keeps the focus outline; turn it off with `focus-visible:outline-none`.
- `InfoTooltip` is now a focusable button named by `label` (default `More information`), shown on every screen size, with `icon`, `side` and `contentClassName`. Inside a `DropdownMenu` it stays a non-focusable glyph, as before, so a menu row never holds a second control.
- `Table` gains `density` (`default` or `compact`), read by `TableHead`, `TableCell` and `TableCaption` without passing it to each; `tableHeadVariants`, `tableCellVariants` and `TableDensity` are exported.
