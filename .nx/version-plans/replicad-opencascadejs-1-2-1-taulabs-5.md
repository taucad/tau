---
replicad: patch
---

Use `@taulabs/replicad-opencascadejs` 1.2.1-taulabs.5 from npm's `next` tag. The mesh view now draws a face that has no wire, such as a whole torus that a fuse merged into one face, with the same face id as the face table. A gap or loop the extractor closes within the kernel's own tolerance is reported separately and no longer counts in `tolerance.trimApproximation`, and a hole that the table's resolution would erase refuses the BRep view instead of vanishing. The `BREP_FACE_UNSUPPORTED` message now says whether the face has no record, an incomplete trim loop or a lost one.
