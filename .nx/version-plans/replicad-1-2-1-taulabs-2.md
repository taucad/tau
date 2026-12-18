---
replicad: patch
---

Use fork release 2 from npm's `next` tag: `@taulabs/replicad` 1.2.1-taulabs.2 and `@taulabs/replicad-opencascadejs` 1.2.1-taulabs.3. The native face-table extractor now writes face table version 1 (`TFN2` buffer version 3): exact revolution and extrusion records, the 64-bit shadows and a per-face info word. `extractFaceTableV1Bytes` returns the buffer and `@taucad/occt-core` decodes it. Nothing in Tau reads it yet; a test checks that every face decodes and writes a strict table.
