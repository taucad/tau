---
viewer: minor
---

The table view of a BRep model picks, highlights and outlines like the mesh view. Its components have the mesh view's ids, so hover, selection, the context menu, the model tree and Hide and Isolate work on them, and a selection survives a switch between the two views of one source file. Edge lines are drawn in the mesh view's line material and follow the trims during a parameter preview. Hover and selection compile no shader.

`BrepTableMesh` takes `sourceFile`, `enableSurfaces`, `enableLines` and `onModelComponentSecondaryPointerCandidate`, and the graphics machine's `brepTablePresented` event takes the table's `unitId` and `manifest`.

Under an orthographic camera the table's faces are drawn at their own depth; they all had one depth, so a face behind could cover a face in front.

A focus or "Show in" request frames the camera on a table's components too. The GPU pick answers `pending` at once when a mesh that draws its own surface has been redrawn. A repeated component id no longer collides with one the model already numbers itself.
