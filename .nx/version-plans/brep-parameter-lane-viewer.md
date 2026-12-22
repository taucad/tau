---
viewer: minor
---

The BRep table view can draw a parameter drag without the kernel. A host gives `BrepTableMesh` a preview source and puts each step of a traced artifact's program into it: the view writes the changed words, boxes, trim indices and instance transforms into the buffers it already has, moves its bounds, and asks for one frame. No React render, no shader compile, no new buffer.

- **`@taucad/viewer/graphics/three/materials/brep-table-preview-source`** (new): `createBrepTablePreviewSource()` with `show(step)`, which answers `drawn`, `waiting` or `refused` in the same call, and `clear()`, which brings the committed words back exactly.
- **The table view reads parametric artifacts** (`TPA0`) as well as plain tables. When a second artifact holds the table on screen, its program is added with no upload and no draw. `BrepTableMesh` gains `preview` and `onPresented`.
- **`BrepTablePresenter`** gains `setBounds()`.
- A trimmed face ends within `f32` rounding of its parameter box (2⁻²⁰ of the largest coordinate). It could reach 1e-5 of its span further, about 0.01 mm on a metre-long rail.
