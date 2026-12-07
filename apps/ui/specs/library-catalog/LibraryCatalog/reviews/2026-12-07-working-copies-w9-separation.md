Project identity working copies W9, OQ1, OQ22 and I15, with the W9 review fixes. `runtime/project-library-commands.ts`
gains `makeSeparateProject`, which re-mints one working copy in place, and `resumeSeparations`, which finishes a
separation a crash cut short. The copy's revisions hold names the project it becomes (a retry reuses the one an earlier
hold named); the row is marked `separating` before the directory's identity record and its chats' `resourceId` change;
a migrated row's library state and layout are written under the key it moves to before the row moves; and the key it
leaves is released as a permanent delete releases a key. `runtime/project-library.ts` runs `resumeSeparations` at
bootstrap, gives the commands `releaseCopyState` (the permanent delete's `releaseWorkingCopyState`), and releases a
key's cloud intent and the app's `deviceStores` together wherever it released the cloud intent alone.
`hooks/project-manager-provider.tsx` exposes `makeSeparateProject`.

LibraryCatalog.tla does not model a row's project id, a working-copy key moving, the revisions hold, the identity record
or the device state a key holds: a separation changes none of the catalog's journal, locks, mutation phases or the
access, discovery and recovery machines. A discovery pass that runs during a separation counts the marked row as known
and applies a planned drop only while the stored row is still the unmarked row it planned against, so the model's
discovery outcomes are unchanged. Permanent delete and dropped-row release keep their order and guards and only release
more per-key state. No action, guard, invariant or verdict of the model changes.

```sha256
2a60b1fd8f371b5c794b06070808ef10040d9042634a5a6af5d964b8b5f72a9b  apps/libs/project-library/src/hooks/project-manager-provider.tsx
3424fddaee40488e5488d505d856917a18f10ca9ec05be2842c667ab70a86a51  apps/libs/project-library/src/runtime/project-library-commands.ts
16459a18331bf3a711c577e776fcf97665cdae6ab89ef80a8232cf353d977737  apps/libs/project-library/src/runtime/project-library.ts
```
