---
viewer: minor
---

A WGSL field casts the ground shadow in the live viewer, as a NanoRaster capture already draws one. The field's presenter traces its solid top down and bottom up over a 64 by 64 grid on its footprint, with the picture's own march, 256-step cap and bounds clip, and the ground shadow closes those spans into a caster for its existing bake. The trace runs once per change of the field's shape (slots, clock, bounds, textures, placement) or of the floor, never for a camera move, and not while a parameter drag still changes it: the shadow settles on where the drag stopped. Like a mesh, a field casts its whole shape through a section cut.

New: `FieldPresenter.ground` and `countGroundTraces`, and from `ground-caster`, `FieldGroundCaster`, `setFieldGroundCaster`, `collectFieldGroundCasters`, `createHeightfieldCaster` and `joinGroundCasters`.
