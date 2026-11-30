---
filesystem: minor
---

A browser tab now keeps a record of its writes to project files in OPFS (STO-25 E1a, sub-lane 2). Before each write to a versioned path, the write seam opens a mark naming that path in a new IndexedDB database, `tau-fs-trust`. After the write it records the file's size and modification time, which removes the mark. Each project directory and linked checkout keeps an id in `.tau/index/root-id`, and the records are keyed by that id. On startup a tab registers itself in the database and runs a short probe to see whether the engine treats names that differ only in case or Unicode form as the same file. If it does, the tab also takes a second, folded lock (`tau-fs-path-fold:`) on each path. Nothing reads the records yet, and every write still goes ahead when the database cannot record it. `workerTimingCounters` gains `trust.unmarked` and `trust.debt`.
