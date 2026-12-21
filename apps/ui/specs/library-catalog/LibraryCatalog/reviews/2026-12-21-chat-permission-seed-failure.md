Chat permission seed (R12). `hooks/project-manager-provider.tsx`: creating a chat still awaits the copy of the Settings
permission default into the new chat, so the chat's first read sees it. The chat is already stored by then, so a seed
that rejects is now logged and no longer fails the creation; the seed itself retries and reports its own failure. The
service's return type widens from `Promise<void>` to `Promise<unknown>` because the seed now answers the mode it set.

LibraryCatalog.tla does not model a chat's permission mode or its seed: a chat appears in the model only as state the
device holds for a project. The chat row is written, and the project touched, on the same path and in the same order as
before, so no action, guard, invariant or verdict of the model changes. The model is unchanged, and TLC was not run for
this note.

```sha256
472560a20b2db84accfa5f49a46e628b3c3b4ab7cafd54fbd0f33d9162fcc068  apps/libs/project-library/src/hooks/project-manager-provider.tsx
```
