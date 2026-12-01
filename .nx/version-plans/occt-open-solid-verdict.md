---
occt-core: minor
replicad: minor
opencascade: minor
---

An open solid is now reported as a geometry error instead of passing silently. OCCT can return a solid with gaps in its boundary, most often from a fillet or chamfer larger than the faces it joins allow, and it still meshes, so the build read as ready while GeoSpec, booleans and exports saw an open body. The Replicad and OpenCascade kernels now check every delivered solid's shells with `BRep_Tool::IsClosed` and report each part with an open solid as a `GEOMETRY_INVALID` error, while still delivering its mesh so the viewer shows the defect. `@taucad/occt-core` exports the check as `countOpenSolids` and `openSolidIssues`. It is topological and costs well under a millisecond on a 400-hole plate.
