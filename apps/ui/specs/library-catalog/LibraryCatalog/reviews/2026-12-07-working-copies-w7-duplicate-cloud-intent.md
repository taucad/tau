Project identity working copies W7, verifier follow-up. `runtime/project-library-commands.ts` records a duplicate's
`default` cloud intent on the working-copy key the command mints for the copy, before it asks the worker to prepare
the duplicate, as a create already does. Before, the intent was recorded only after the duplicate was journaled and
applied, so a page that closed in between left the replayed copy with no intent.

The model does not represent cloud intent: it is per-copy local-storage state outside the catalog's rows, journal and
locks. The duplicate's lock, journal write, commit and failure paths are unchanged. No action, guard, invariant or
verdict of LibraryCatalog.tla changes.

```sha256
0ca2e1f36dc8c3875dbcc1fddd5a01e5c61efdaec9b4c2b5ed30de3e2579b11a  apps/libs/project-library/src/runtime/project-library-commands.ts
```
