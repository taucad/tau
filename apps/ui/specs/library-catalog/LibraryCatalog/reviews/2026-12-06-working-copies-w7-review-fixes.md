Project identity working copies W7, review round 1. `runtime/project-library.ts` changes in three places. Route access
resolves a route's keys and answers a minted key whose row is gone, or was never read in this realm, as
`discovery-required` (and the no-database path as `unavailable`), so the pass that follows classifies the copy as
missing instead of the access failing on a parse. A verified route answers the row's key as the project's `id`, the
same key a listing and a pass's route view name it by. The discovery plan is given the journal rows this library has
already read, so a pass that finds an unfinished create's or duplicate's directory before its commit registers it under
the key the operation journaled; nothing new is read from the journal.

The model's route access reads storage for the routed row and answers missing when no row names the route; a key
whose row is gone was already `~Exists` there, and `discovery-required` leads to the same pass the model's access
takes. Which key a registration takes is not modelled: the model has one row per project. No action, guard, invariant
or verdict of LibraryCatalog.tla changes.

```sha256
c75e73e65d5333b92508ca65a02e73550edf421bcc2fabe0e480c74e5394dd0a  apps/libs/project-library/src/runtime/project-library.ts
```
