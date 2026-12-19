---
replicad: patch
---

Use `@taulabs/replicad-opencascadejs` 1.2.1-taulabs.4 from npm's `next` tag. The native face-table extractor now makes every trim loop meet rule V5: trims below the join tolerance are replaced by chords (their error is reported in `tolerance.trimApproximation`), gaps between edges are closed only within the kernel's tolerance there, and a face with no wire is written untrimmed. Seven Replicad examples that the kernel refused with `BREP_TABLE_INVALID` now write valid tables.
