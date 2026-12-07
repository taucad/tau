Project identity working copies W8, merged with W7 review round 2. `runtime/project-library-commands.ts` now carries
both changes: W7 records a create's cloud intent on the minted working-copy key before the worker prepares the create,
and W8 takes `anotherCopy` on a create so **Download another copy** can make a second working copy of a held project
id. The two touch different steps of the create and the merge kept each as it was reviewed.

The model does not represent cloud intent, and abstracts a create to a new row with its own key. The create's lock,
journal write, commit and failure paths are unchanged. No action, guard, invariant or verdict of LibraryCatalog.tla
changes.

```sha256
533b13c3c7820e78f45badd80c31b315800e7e807aa4b7a673bce47aa816748b  apps/libs/project-library/src/runtime/project-library-commands.ts
```
