Branded ids ID1b review, recovery rows by route. A recovery row now names the route it holds back beside its project:
`PendingProjectRecovery` carries `routeId: WorkingCopyId` (a delete's journaled route, a pre-W2 delete's project id
migrated key, a create's or duplicate's library row key) and a `projectId` typed `ProjectId`. `library-recovery.machine.ts`
carries the route on its rows, its projection and its `rowStarted` event; `project-library.ts` relays it as
`recoveryStarted { routeId }`; `library-access.machine.ts` matches a held row (`heldRow`) and a started row
(`recoveryStarted`) to a question by route instead of comparing the journal's project id with the question's route key.
The comparison the earlier ID1b review recorded as seen, not changed, is fixed here: a minted working-copy key never
equalled its project id, so its route was answered `error` instead of `recovering` while its own row recovered. A
mixed comparison of the two kinds no longer typechecks.

The model's `p` is one project seen through one route, and every row it describes is a migrated copy, whose route is its
project id's key: for those the new match keys on the same value the old one did. Every action, guard and lock keys as
before, the alphabet and the machines' states are unchanged, and no action, guard, invariant or verdict of
LibraryCatalog.tla changes.

```sha256
4c634f1703f346beacf00ff22bfe7111a75769a1089133d1b006735ca04c2c83  apps/libs/project-library/src/machines/library-access.machine.ts
21e4e4f2d074ecd50f0fcf58eab27f27875cc6718008f5ff75fbd3e460e4d7a8  apps/libs/project-library/src/machines/library-recovery.machine.ts
a9286f31b05a694978d299fe52d47eb0ed23a30b742a206cb7c0f20f636a2899  apps/libs/project-library/src/runtime/project-library.ts
```
