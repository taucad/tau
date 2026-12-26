---
brep-table-core: minor
viewer: minor
---

A parameter drag that only the kernel can answer can be drawn between two of its answers.

- **`combineAnchors(anchors)`** in `@taucad/brep-table-core` takes the tables a drag was given, newest first, each with the parameter's value, and answers the words that move between them with what they are at another value: a parabola through the newest and the two nearest, a line through two. It never blends two structures, and it refuses tables that list their parts, faces, loops or corners in another order, a value far past the answers, and a picture whose corners come apart. What `applyOutputs` then draws is an estimate: mark it so, and never commit, capture or export it.
- **`BrepTablePreviewStep`** in `@taucad/viewer/graphics/three/materials/brep-table-preview-source` gains `outputs`, for a step whose words are not the artifact's own. The table view draws it on a table with no program too, on the grids it has.
