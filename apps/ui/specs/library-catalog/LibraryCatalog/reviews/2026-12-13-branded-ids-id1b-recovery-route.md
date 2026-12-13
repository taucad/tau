Branded ids ID1b review, recovery rows by route. A recovery row now names the route it holds back beside its project:
`PendingProjectRecovery` carries `routeId?: WorkingCopyId` (a delete's journaled route, a pre-W2 delete's project id
migrated key, a create's or duplicate's library row key) and a `projectId?` typed `ProjectId`. `library-recovery.machine.ts`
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

A journal row whose keys do not parse (a legacy delete whose id is not a project id, or a corrupt route) is read without
the throw that took the whole journal read down: its `routeId`, and its `projectId` when that does not parse either, are
absent, so `rowStarted`, `recoveryStarted` and `rowSettled` carry them optionally, `heldRow` and `recoveryStarted` match
no route for it, and `rowCancelled` names the cancellation's own project id (the same value for every row that can be
cancelled). Such a row lists, fails its own replay and can be discarded; it is outside the model's `p`, and its absent
keys equal no question's route or project, so no action, guard or verdict changes.

```sha256
d646f38a6fa7687ee190862d892a81adf4d013b5a789877bd4f0c7322ecee4ca  apps/libs/project-library/src/machines/library-access.machine.ts
50dd7093b718e0a7299a2e381e9bc2093c7a8d6b8378a605fce3bd5a9583de9c  apps/libs/project-library/src/machines/library-recovery.machine.ts
a9286f31b05a694978d299fe52d47eb0ed23a30b742a206cb7c0f20f636a2899  apps/libs/project-library/src/runtime/project-library.ts
```
