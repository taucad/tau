---
viewer: minor
---

The BRep table view can draw a parameter drag without the kernel. A host gives `BrepTableMesh` a preview source and puts each step of a traced artifact's program into it: the view writes the changed words, boxes, trim indices and instance transforms into the buffers it already has, moves its bounds, and asks for one frame. No React render, no shader compile, no new buffer.

- **`@taucad/viewer/graphics/three/materials/brep-table-preview-source`** (new): `createBrepTablePreviewSource()` with `show(step)`, which answers `drawn`, `waiting` or `refused` in the same call, and `clear()`, which brings the committed words back exactly.
- **The table view reads parametric artifacts** (`TPA0`) as well as plain tables. When a second artifact holds the table on screen, its program is added with no upload. `BrepTableMesh` gains `preview` and `onPresented`. `onRefusal` and `onPresented` name the bytes they speak of, which can be those of the artifact before the current one.
- **`BrepTablePresenter`** gains `setBounds()`.
