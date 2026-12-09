---
taucad-ui: patch
---

`InfoTooltip`'s glyph control is a touch host (`touch-target`): under a coarse pointer its layout can give it a 44 px tap with `touch-reach-*` or a bar's `touch-gap-*` (Mobile UI Policy, Rule 1). It sets no reach of its own, so neighbouring glyphs never overlap, and nothing changes under a fine pointer.
