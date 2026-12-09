---
taucad-ui: patch
---

Below `md`, every single-line field is a capsule (Mobile UI Policy, Rule 3): `Input`'s default variant, a single-line `InputGroup` and `CommandInput` take `max-md:shape-round`, as `SearchInput` already did. A `Textarea`, and an `InputGroup` that holds a textarea or a block addon, keep their corner. `SearchInput`'s clear is a circle concentric with the capsule's end at phone width: 28 px inset 8 px in a `chrome` (44 px) field, 24 px inset 6 px in a `control` (36 px) field, 24 px inset 4 px in the shipped 32 px field, and the typed text stops before it. From `md` up nothing changes.
