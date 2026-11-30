---
filesystem: minor
revisions: minor
---

Time the cold open's remaining serial work (STO-25 WP3 and WP4, step 1). `workerTimingSpans` gains `import.keep`, `import.index`, `import.refs`, `open.afterImport`, `apply.capture`, `apply.build` and `apply.prepare`; the revision layer records them around a catalogue import's kept batches and their pack indexes, a fetch's ref writes, the rest of an opening sync after its authored fetch, and a tree write's capture under its fence, target build and preparation. Nothing else changes.
