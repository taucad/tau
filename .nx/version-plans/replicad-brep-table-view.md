---
replicad: minor
runtime: minor
---

The Replicad kernel offers a third view, `brep`: the build's face table (`model/vnd.tau.brep-table`, `tau.face-table/1` at capability `table`), listed after `model` so the mesh stays the default. The table is extracted from the build's shapes only when the view is requested, one extractor call a part, and with compute reuse on each part is kept beside its meshes. A face the extractor cannot write refuses the view with the new runtime issue code `BREP_FACE_UNSUPPORTED`, naming the first such face; the mesh view is unaffected. The kernel version is 1.8.0.
