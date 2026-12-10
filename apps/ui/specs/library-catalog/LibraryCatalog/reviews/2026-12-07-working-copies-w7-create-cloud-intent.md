Project identity working copies W7, review round 2. `runtime/project-library-commands.ts` records a create's cloud
intent (`default`, or `open` for a create that opens a cloud project) on the working-copy key the command mints, before
it asks the worker to prepare the creation, and clears it when the create fails. Before, the intent was recorded only
after the worker had journaled the create, so a pass that registered the journaled copy in between read no intent for
its key. `runtime/project-library.ts` is unchanged since the W7 switch review; this note acknowledges it again
alongside the command file.

The model does not represent cloud intent: it is per-copy local-storage state outside the catalog's rows, journal and
locks. The create's lock, journal write, commit and failure paths are unchanged. No action, guard, invariant or verdict
of LibraryCatalog.tla changes.

```sha256
c722e59caa05d29ce25a92c3e727005f023a30c48ef7ff41cc26fb818a186a3d  apps/libs/project-library/src/runtime/project-library-commands.ts
78d733aa524db091a264f605239e01624966f831b35739d97cdf316bf935b8ea  apps/libs/project-library/src/runtime/project-library.ts
```
