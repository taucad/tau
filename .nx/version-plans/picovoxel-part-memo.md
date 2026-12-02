---
picovoxel: minor
---

`@taucad/picovoxel` keeps each delivered part's validated mesh, cost-report figures, packed GLB node and STL bytes in a per-worker memo (256 MiB, least recently used first) while compute reuse is on, keyed by the operation tier's name for the part's field, the voxel size, the field's lane, the region and the meshing. An edit meshes only the parts it changed; a part the tier cannot name is keyed by its grid hash for its mesh only. `picovoxel.render-output` reports `partsMeshed` and `partsReused`. Output bytes are unchanged.
