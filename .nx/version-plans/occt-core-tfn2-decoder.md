---
occt-core: minor
brep-table-core: minor
---

`@taucad/occt-core` decodes the Replicad fork's native face-table part buffer. `decodeTfn2Part(bytes, { name, componentId, selector })` reads a `TFN2` buffer (version 3, the one `extractFaceTableV1Bytes` in `@taulabs/replicad` returns) into `@taucad/brep-table-core`'s `FaceTablePartInput`, with left-handed frames normalised, the 64-bit shadows, and the per-face parameter maps. It also returns the faces with a fatal failure (no record, a dropped trim or a dropped wire), each with its surface class, so a host can refuse the BRep view before it writes a table; the kernel ids of every face and edge; the diagnostics lines; and the extractor's counters. A buffer whose magic, version or header size it does not know, whose section lengths disagree with its counts or its shadows, or whose faces or loops name loop or curve ranges outside their records or overlapping each other, is refused with a `TFN2_` issue before any range is walked, and the host keeps the mesh view.

`FaceTablePartInput` gains the host-only `parameterMaps` (one byte a face: 0 the kernel's parameter, 1 patch-linear in `u`, 2 in `v`, 3 both). Like the shadows it is never written into a table.

`writeFaceTable` bounds the parameter box of an arc to one full turn, so an arc with a huge start or sweep no longer stalls the writer before its validation refuses the record.
