Project identity working copies W2 (authority route keys, I1). The authority no longer marks a copy of a shared id
`duplicate-id`: every copy reaches the library `valid`, and the library marks the copies no route binds itself
(`markUnboundCopies` in `project-library-storage.ts`), with every copy marked when no route row exists (the start without
a library database). A pass's catalog, epoch and writes are what they were: the same entries reach the planner with the
same statuses, so `PassStarted`, `PassSettled` and the orphan sweep keep their correspondence, and the access machine's
`conflict` answer reads the same marks, one of the abstracted answers of the same fenced reads.

The library's calls into the authority carry a route id beside the project id: a route verification and a permanent
delete address `/projects/<routeId>` and verify the directory against the project id, and a journaled permanent delete
and its cancellation name the route beside the project. Every route id is its project id's migrated key until the
working-copies store mints its own (W7), so every route, lock, journal row and read is the one it was; the discovery and
access machines change only their discovery types (`library-discovery.types.ts`). No action, guard or verdict changes.

```sha256
9631e690413a355511f307682e9340f62918146bae3025996dfa53ad729cb3da  apps/libs/project-library/src/machines/library-access.machine.ts
3bbf96afcff75bf70908387d8f62472a6ad214a377ea62a1631f29947351ee41  apps/libs/project-library/src/machines/library-discovery.machine.ts
5aeb5606da2e6bf0226c3a07a69f0f401f75bd2ee11fd18a912b52725621da9a  apps/libs/project-library/src/runtime/project-library-commands.ts
4778871f9aba31fd92013b87eaa678034dc4816356c70c2ca8772e52dd28deb1  apps/libs/project-library/src/runtime/project-library-workspace.ts
d519341054953dedef6961f8b67121350ddacacac631cacc359bdeccca75d2a5  apps/libs/project-library/src/runtime/project-library.ts
```
