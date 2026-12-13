STO-25 D4 (placement ids deleted, operator ruling R-1): `project-directories.ts` no longer hands the write seam the
staging's ids for the files an import's placement moves into its project; the scope names the same paths, and its record
writes those files' rows with their stat only. The `tree/` existence checks still run just before the scope opens, on the
import's private staging, and choose the same entries to move. The moves, folders, modes, the facts record, the manifest
and every discovery read, install and verdict are the same calls in the same order: the index sees nothing new, and no
action or verdict of the model moves.

This pins the deletion on top of project identity working copies W6 and W7, which changed the file on main under their
own reviews (the alias guard, the identity read from a repository's remote, and route keys). Neither touches the
placement this deletion edits, and the deletion touches none of their reads, installs, clears or counters, so each
review still holds for the combined text and no modelled action changes.

```sha256
8f58b361285025703b4c5df30046da64e84f5da8d7398ebaf8bface420399cd5  project-directories.ts
```
