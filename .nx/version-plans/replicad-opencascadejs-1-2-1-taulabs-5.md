---
replicad: patch
occt-core: minor
---

Use `@taulabs/replicad-opencascadejs` 1.2.1-taulabs.5 from npm's `next` tag. The mesh view now draws a face that has no wire, such as a whole torus that a fuse merged into one face, with the same face id as the face table. A gap or loop the extractor closes within the kernel's own tolerance is reported separately and no longer counts in `tolerance.trimApproximation`, and a hole that the table's resolution would erase refuses the BRep view instead of vanishing.

`decodeTfn2Part` returns three more statistics, for diagnostics only: `droppedDegenerateTrims`, `closedGaps` and `kernelClosure` (mm). They are 0 for a buffer from an earlier extractor, which still decodes. The `trim-dropped` and `wire-dropped` causes now also cover a loop the kernel leaves open and a loop the table cannot resolve, and the `BREP_FACE_UNSUPPORTED` message says which of these happened.
