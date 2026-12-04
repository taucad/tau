E1b-5 (placement rows): `project-directories.ts` hands the seam the staging's ids (blob id and SHA-256) for each file
an import's placement moves into its project, on the write scope the placement already opens, so the scope's record
puts them in those files' rows. The `tree/` existence checks that chose which entries to move now run just before the
scope opens instead of just inside it; they read the import's private staging, which no other writer touches. The
moves, folders, modes, the facts record, the manifest and every discovery read, install and verdict are the same calls
in the same order: the index sees nothing new, and no action or verdict of the model moves.

```sha256
c2e4ababf6b14ffab38b1bfa5aaf71cedf7d53237e47688fa8b90821d395dc25  project-directories.ts
```
