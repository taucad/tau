Branded ids ID1c, with no change in behaviour. `library-recovery.machine.ts` types the project ids its events and
selectors carry (`asked`, `mutationAsked`, `rowCancelled`, `rowSettled`, `gated`, `selectMutationGated`,
`selectProjectRecovering`) as `ProjectId`, and a replay's `projectId` as `ProjectId | undefined` in place of the empty
string that stood for an absent one; every row that reaches a replay with a project id carries the same value as before,
and a row without one is replayed exactly as the empty string was. `project-library.ts`, `project-library-commands.ts`
and `project-manager-provider.tsx` name the route key they already passed as `routeKey`: chat invalidation, the chat
placement write and the chat-log lease are keyed by the same working-copy key as before, and the journal's own
`projectId` fields stay unbranded strings, read back as written.

The model's `p` is one project seen through one route; no row, lock, guard or comparison now keys by another value, the
alphabet and the machines' states are unchanged, and no action, guard, invariant or verdict of LibraryCatalog.tla
changes. TLC was not run for this note.

```sha256
787b0175b02a29728b3e5d4c4d1267f2da26f63bd0f762c3c0983766c52c2277  apps/libs/project-library/src/hooks/project-manager-provider.tsx
a35aac2a00e36ba5eede8d17ade1e5e9ebaa701bf1698c5f8bced07c57f3a22a  apps/libs/project-library/src/machines/library-recovery.machine.ts
10639ab171f4adbd0028035eb86b803b5d2ba3ea8f4dbeb8f7bc6fbaa9f7590c  apps/libs/project-library/src/runtime/project-library-commands.ts
2e832c4ce10c2c958c042ea1e98a030b8951503c81f9f21431be7fab61e7f6c1  apps/libs/project-library/src/runtime/project-library.ts
```
