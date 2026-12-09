Project identity working copies W7, verifier follow-up. `runtime/project-library-commands.ts` no longer clears a
create's or a duplicate's cloud intent when the worker's answer fails. A failed answer can come after the worker
journaled the operation (a transport that failed once the journal was written), and that journal's replay commits a
stub that needs its intent; an intent under a minted key that nothing journaled names no copy.

The model does not represent cloud intent: it is per-copy local-storage state outside the catalog's rows, journal and
locks. The create's and the duplicate's lock, journal write, commit and failure paths are unchanged: a failed answer
still abandons the mutation. No action, guard, invariant or verdict of LibraryCatalog.tla changes.

```sha256
e53af4042f65ab50b4bb2191ef49a6fd27952abf299da31b37754a5fc425298b  apps/libs/project-library/src/runtime/project-library-commands.ts
```
