Project identity working copies W8, OQ5 and I11. In `runtime/project-library-commands.ts` the create's `anotherCopy`
option changes from a flag to the keys of the rows the open's prompt read (`anotherCopy: { besides }`). The create still
reads the project's working-copy rows before anything is readied or written, and now refuses unless they are exactly
those keys: with no `anotherCopy`, unless there are none ("This project is already on this device."), as before; with
it, unless the rows are the ones the prompt read, so a copy another tab downloaded or found since is never cloned
beside. The check is a refusal before the create's journal and writes; the create's journal, commit, replay and the
listing invalidation it owes are unchanged.

LibraryCatalog.tla models the catalog's epochs, passes, access answers and the library's journaled operations; it does
not model which rows a create's caller expects to exist, and a refused create writes nothing. No action, guard,
invariant or verdict of the model changes, so TLC was not run for this note.

```sha256
169c5f3bfc395779ee59bf5ee271454869791766c4d97eeeda2f064f78b0ea69  apps/libs/project-library/src/runtime/project-library-commands.ts
```
