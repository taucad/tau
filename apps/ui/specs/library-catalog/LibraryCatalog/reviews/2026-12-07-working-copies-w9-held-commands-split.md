Project identity W9, Home critical budget. `runtime/project-library-commands.ts`: the held-copy commands
(`makeSeparateProject`, `resumeSeparations`, `heldCopyChoice`, `recordHeldChoice`, `keepInSync`) and the separation's
steps (`#finishSeparation`, `#releaseSeparatedKey`) moved unchanged into `runtime/held-copy-commands.ts`, which each
`ProjectCommands` method reads through `loadCode` when it runs. The held row's writes moved from `handle-store.ts`
into `@taucad/files-ui/filesystem/held-copy-rows`, the folder's held copies into `runtime/held-copy-folder.ts`, and the
separation's on-disk read into `held-copy-commands.ts`. The methods keep their names, signatures and order of steps.

LibraryCatalog.tla does not model a row's project id, its separation mark, the revisions hold or a recorded choice, and
where a command's code is loaded from is outside it. The journal, locks, mutation phases and the access, discovery and
recovery machines are unchanged. No action, guard, invariant or verdict of the model changes.

```sha256
28aced8494710080b60d1600956b86b2b154dbe2ad1aa6cf03245c9d15a39b52  apps/libs/project-library/src/runtime/project-library-commands.ts
```
