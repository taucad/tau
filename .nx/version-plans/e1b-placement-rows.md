---
filesystem: minor
---

An import's placement records its rows with the staging's ids, and the Project Index's racy guards answer to the trust rule on a trusted root (STO-25 E1b-5). Trust stays off by default; with it off nothing a reader sees changes.

- **Placement rows.** The placement of a staged import hands the write seam the staging's blob id and SHA-256 for each file it moves into the project, in its one write scope, so the scope's record puts them in those rows. A file an earlier attempt placed, or one written in place, is not written by this placement and carries no ids, so it is measured; a placement that fails records nothing.
- **The import facts record on a trusted root.** A root whose trust switch is on never reads `.tau/import.json`: its rows answer for the placement, whenever it is opened, with no clock. Its index removes the record, unread, when it opens the root. With trust off, the record and its ten-minute and two-minute windows are as they were.
- **The racy guards.** `ProjectIndex.trusted` takes the trust rule's row for a path: the row then decides alone, trusting the held facts only at its exact size and mtime and when the ids both hold agree. On a trusted root, `ProjectIndexes` asks the rule for the paths the racy guard would refuse, in `facts` and in a compare's `racy` paths; elsewhere the racy guard stays. `ProjectIndexesOptions` takes `trust`, which the service passes on.
