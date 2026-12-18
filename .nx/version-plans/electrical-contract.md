---
geometry-core: minor
runtime: minor
---

GLB and glTF files can carry an electrical document: the `TAU_electrical` extension (version 1) holds a board's layers, nets, components, pads, traces, vias, pours and markers.

- `@taucad/geometry-core` adds the `TauElectrical` glTF-Transform extension, which `tauCadGltfExtensions` now registers. The document's bytes go in their own buffer view and pass through a read and write unchanged. Each board is bound to a scene node with a 4×4 matrix, and its node index is remapped when nodes are removed.
- On export, a coordinate or unit change re-expresses each board's matrix in the new frame. When nothing is bound, the export drops the extension and removes its `extensionsUsed` entry, so a stale frame is never written.
- `@taucad/runtime` re-exports the `tauElectricalExtension` constant.
