---
brep-table-core: minor
---

New package `@taucad/brep-table-core`: the kernel-neutral BRep face table, `tau.face-table/1` (`TFT1`). `readFaceTable` and `validateFaceTable` check a table against rules V1 to V15 and report `TABLE_` issues in contract order; `writeFaceTable` writes a table from neutral part input after `normalizeFrames` makes every frame right-handed; `structureSignature` and `structurePreimage` give the structure signature; `recomputeDerived` rewrites the face and loop boxes of faces a host changed; `buildFaceHierarchy` and `buildInstanceHierarchy` build skip-linked hierarchies from derived boxes; `intersectRay` is the CPU reference intersector.
