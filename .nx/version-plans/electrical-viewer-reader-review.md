---
electrical: patch
viewer: patch
---

Fixes from the review of the viewer's electrical reader.

- `createElectricalHitIndex` lists an object whose bounds span more than 64 grid cells once, beside the grid, instead of in every cell it covers, so board-wide traces no longer multiply the index's size. Hits and their order are unchanged.
- A polygon pad or pour is hit on its edges at zero tolerance, as circles and rectangles already were.
- `admitElectrical` measures a text source in UTF-8 bytes against `maxBytes`, as it measures bytes; text with multibyte characters could pass the limit before.
- The viewer drops a GLB's `TAU_electrical` extension that is not an object with one warning instead of failing the model load, and screens every electrical metadata block of a drawing for markup, not only the first.
- `@taucad/viewer/graphics/metadata/electrical-manifest` exports `electricalDocument` and the rest of the reader.
- The model interaction falls back to the drawing offered last whatever its key (`drawingOfferOrder` records the order), and counts a display change when that fallback prunes hidden, isolated or faded parts.
- A standalone viewer keeps its selection across a new drawing of the same file, and a drawing that fails to parse withdraws the parts manifest the previous one offered.
