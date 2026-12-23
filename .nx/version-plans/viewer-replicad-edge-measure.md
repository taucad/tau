---
viewer: patch
---

Measuring in the mesh view can pick a whole B-rep edge of a Replicad model, such as a hole's rim, a curved edge or a cylinder's seam. Before, only edges derived from the triangles were offered, and on a curved face many of those are single facets. GLBs written by Replicad kernels before 1.10.0 count edge groups in vertices under the scalar unit; the viewer recognizes and reads them too.
