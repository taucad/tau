STO-25 D4 (placement ids deleted, operator ruling R-1): `project-directories.ts` no longer hands the write seam the
staging's ids for the files an import's placement moves into its project; the scope names the same paths, and its record
writes those files' rows with their stat only. The `tree/` existence checks still run just before the scope opens, on the
import's private staging, and choose the same entries to move. The moves, folders, modes, the facts record, the manifest
and every discovery read, install and verdict are the same calls in the same order: the index sees nothing new, and no
action or verdict of the model moves.

```sha256
7e68dec59d1bb4bbe97b3760a99b3574192b09012e493975c985582077bd19d0  project-directories.ts
```
