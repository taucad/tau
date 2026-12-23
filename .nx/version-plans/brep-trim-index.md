---
viewer: minor
---

The BRep table view tests far fewer trim curves at a pixel. A face with more than eight trim curves now carries an index: uniform bands of `v`, each listing the curves that cross it, so a pixel tests the curves of its band instead of every curve of the face (one gearbox face has 3,673). The picture is the same in every pixel. The index is built from the table on load and lives in the buffer the presenter already binds.

- **`@taucad/viewer`**: `BrepTablePresenter` gains `indexTrims()`: a host that writes trim words with `writeWords` calls it once after the step's last write. Until then the faces written are drawn without an index, right but slower. `BrepTablePackCounts` gains `trimIndexFaces`, `trimIndexBytes` and `trimFullest` (the most trim curves a point of a face is tested against), and `BrepTablePack` gains `trims`.
