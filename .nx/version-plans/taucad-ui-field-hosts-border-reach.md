---
taucad-ui: patch
---

Under a coarse pointer, `touch-target` measures its reach from the host's border box, so a bordered control reaches as far past its border as a borderless one past its edge, and its hit area is capped at the 44 px target on each axis. A field's wrapper is its tap host: `InputGroup`, `SearchInput` and the new `InputHost` take a reach and focus their field on a tap on the wrapper or its reach, and lay that reach under the field, which keeps its own taps. A `chrome` `SearchInput` draws 44 px with its 20 px glyph inset 12 px under a coarse pointer at every width. Nothing changes under a fine pointer.
