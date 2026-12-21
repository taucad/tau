---
viewer: minor
---

The BRep table view now draws models with freeform faces. A face stored as a Bézier set (face kind 7), such as a loft, a sweep, a twisted extrusion or a fillet the kernel keeps as a B-spline, used to refuse the whole view with `TABLE_FACE_KIND_UNSUPPORTED`. It is now drawn as an evaluated grid: the GPU evaluates each patch on a fixed parameter grid and trims it like any other face. The grid stays within 1e-4 of the part's size from the true surface; a face of many small or nearly flat patches is drawn with a coarser grid. Faces of kinds 8 and 9 are still refused.

- **`@taucad/viewer`**: `BrepTablePresenter` gains `freeformMeshes` (one instanced draw for each grid level of `brepGridLevels`), `freeformMaterial`, `freeformPickMaterial`, `freeformHit` and `createFreeformHitMaterial`. `BrepTablePackCounts` gains `analyticDraws`, `grids` and `gridLevels`. `brepGridSplit`, `brepGridChordFraction`, `brepGridChordFloor` and `brepGridMaxSplit` describe how a Bézier set is split. `brepTableFreeformAtRest` names the freeform technique at rest (`grid` until the hardware bench decides).
