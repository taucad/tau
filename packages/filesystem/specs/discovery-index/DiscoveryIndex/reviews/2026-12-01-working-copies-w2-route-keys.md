Project identity working copies W2 (authority route keys, I1): `project-directories.ts` no longer marks a copy of a
shared id `duplicate-id`. That status was a pure step over a finished pass's snapshot, after the index had answered;
each copy now keeps the `valid` entry its own reading gives, and copies of a shared id still carry the time their
`tau.json` last changed, read and installed as before (`installModifiedAt`). The index stores per-directory readings with
no cross-directory status, so nothing in it moves (fast-path blueprint, W2 row).

A route verification and a permanent delete take the route id beside the project id: they address and revoke
`/projects/<routeId>` and verify the directory's identity record against the project id, under `project:<projectId>`
and `project:<routeId>`, which are one lock while every route id is its project id's migrated key. The identity reads
yield the `ProjectId` kind, and the identity machine's inputs and results carry it. The reads, their captures, the
writes, the taps and the facts they publish are the same calls in the same order: every action and verdict is
unchanged.

```sha256
a6f23375ba528b67825ffb8ca06eb6450d7e67e2aeba973cecbd94e66775045d  project-directories.ts
```
