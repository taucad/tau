---
filesystem: minor
---

An import's placement records its rows with the staging's ids, and the Project Index's racy guards answer to the trust rule on a trusted root (STO-25 E1b-5). Trust stays off by default; with it off nothing a reader sees changes, beyond the merge fix below.

- **Placement rows.** The placement of a staged import hands the write seam the staging's blob id and SHA-256 for each file it moves into the project, in its one write scope, so the scope's record puts them in those rows. A file an earlier attempt placed, or one written in place, is not written by this placement and carries no ids, so it is measured; a placement that fails records nothing.
- **The import facts record on a trusted root.** A root whose trust switch is on never reads `.tau/import.json`. When the index opens a trusted root that is itself a project directory, it removes that root's record through the authority's own route (its locks and its change event), never awaited; a `.tau/import.json` in a subfolder is left alone. With trust off, the record and its ten-minute and two-minute windows are as they were.
- **The racy guards.** `ProjectIndex.trusted` takes the trust rule's row with the digests the caller takes: the row then decides alone, at its exact size and mtime, only when it holds each digest asked and it equals the held facts'. On a trusted root, `ProjectIndexes` asks the rule once per `facts` or `compare` call, for the paths the racy guard would refuse (a compare's racy paths for their blob id); elsewhere the racy guard stays. `ProjectIndexesOptions` takes `trust` and `remove`, which the service passes on.
- **Facts are never merged across reads of different bytes.** `ProjectIndex.recordFacts` replaces, rather than merges, facts held for a path an external fact left unknown, facts read within the racy window of their bytes, and facts newer than the read being recorded. With trust off this only measures again in that edge case.
