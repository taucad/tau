---
taucad-ui: patch
---

Under a coarse pointer a switch, checkbox or radio is reached through a 44px row, and its control keeps its own box. A `Label` that wraps one of them and a horizontal `Field` that holds one take `min-h-touch-row`; the field's label fills that row, so a tap above or below its text still reaches the control. `SwitchRow` already did. Nothing changes under a fine pointer.

At phone width an `InputGroup` insets a leading icon addon as far from its start as from its top and bottom (Mobile UI Policy OP6): 9px of padding, plus the 1px border, for the 16px glyph in a 36px field, and the same rule at the `chrome` size. From `md` up the addon keeps its 12px. `SearchInput` already met the rule at every size.

`CarouselPrevious` and `CarouselNext` draw their circle through `shape='round'` in place of `h-8 w-8 rounded-full` (the same 32px circle) and grow their hit area into the room beside the slides under a coarse pointer (`touch-reach-1.5`).
