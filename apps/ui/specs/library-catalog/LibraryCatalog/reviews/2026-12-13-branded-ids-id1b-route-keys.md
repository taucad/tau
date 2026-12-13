Branded ids ID1b. The library's route-keyed seams now name and type the key they carry: `library-access.machine.ts` asks
and answers `accessAsked` by `routeKey: WorkingCopyId` and hands its ports the same key under that name (the port inputs
are named aliases); `project-library.ts` and `project-library-commands.ts` take `routeKey: WorkingCopyId` for every
command a row's route reaches (read, update, repair, duplicate, trash, restore, permanent delete, quiescence, session
close, separate and keep in sync), while `beginMutation` and the permanent-delete target keep the project's
`ProjectId`; `project-library-workspace.ts` and `hooks/project-manager-provider.tsx` follow the renamed parameters. The
values passed are the ones passed before; only their names and types changed.

The model's `p` is one project seen through one route. Every action, guard and lock still keys on the same value it
keyed on, the journal, locks, mutation phases, recovery loop and the access and discovery machines keep their states
and events, and the alphabet is unchanged. No action, guard, invariant or verdict of LibraryCatalog.tla changes.

Seen, not changed: the access machine still matches a recovery row (`recoveryStarted`, `heldRow`) to an open question
by comparing the journal's project id with the question's route key. The two agree for a migrated row, whose key is
its project id, which is every row the model and today's tests describe; a minted working-copy key never matches. This
predates ID1b and is reported to its owner (W7) rather than changed here.

```sha256
85e8f522c8d4474c95d02b774b16f8c6abe9ee68dd76df5d5fd906241c2a1214  apps/libs/project-library/src/hooks/project-manager-provider.tsx
bb2d861dbbb719f65b2070540553a551d2ccf0e8abf3c192d9004623c2a2fce6  apps/libs/project-library/src/machines/library-access.machine.ts
ed50de7baf5874273595bdc8cdb4d88347a507fadb5855590f1bbd94857bee23  apps/libs/project-library/src/runtime/project-library-commands.ts
5efd18f3d82c5d4a4586fa2f81c499536ed1cace69f28e63282109c244ee846d  apps/libs/project-library/src/runtime/project-library-workspace.ts
6aa353b980ac610fee65bbef3b5f068b438f39babc1a7846a1d8f6c493907488  apps/libs/project-library/src/runtime/project-library.ts
```
