---
occt-core: minor
---

`decodeTfn2Part` returns three more statistics, for diagnostics only: `droppedDegenerateTrims`, `closedGaps` and `kernelClosure` (mm). They are 0 for a buffer from an earlier extractor, which still decodes. The `trim-dropped` cause now also covers a loop the kernel leaves open, and `wire-dropped` a loop the table cannot resolve.
