---
taucad-ui: minor
viewer: minor
workbench-panes: minor
---

Fields take their height, corner and fill from one field scale (`@taucad/ui/components/field-size.variants`). `Input`, `InputGroup` (and so `PasswordInput`), `SearchInput`, a default-size `SelectTrigger`, `Textarea` and the new `FieldTrigger` draw 36px on a phone and 32px from `md` up (`fieldSize='dense'` is 28px under a fine pointer), with one corner, `rounded-field` (`--radius-field`, the `rounded-md` step), at every width, and fill from `--field-fill`, the page background resolved at the root, so a field stays white inside a surface that remaps `--background`. A search field (`SearchInput`, `CommandInput`, an `Input` of `type='search'`) is a capsule at every width, with a round clear concentric with its end. A page or sheet search's phone height is the new `--field-search-size` token (44px). `Input`, `InputGroup`, `SearchInput` and `SelectTrigger` take `controlSize`, and `Input`, `InputGroup` and `SearchInput` take `fieldSize`. `FieldTrigger` is a picker's trigger drawn as a field, with a trailing chevron, exempt from `surface`. `cn` treats `rounded-field` as a radius.

Breaking: from `md` up a default `SelectTrigger` and an `InputGroup` draw 32px where they drew 36px; a single-line field is no longer a capsule on a phone; `Input` draws 36px on a phone where it drew 32px; an `InputGroup` and a default or `md` `SelectTrigger` now fill from `--field-fill` with a shadow where they were transparent. A site's own `h-*`, `rounded-*` or `bg-*` still replaces the scale. The Parameters fields keep their own look, the phone capsule included, until the Parameters redesign.
