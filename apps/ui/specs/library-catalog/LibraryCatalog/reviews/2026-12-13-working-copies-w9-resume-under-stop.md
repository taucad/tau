Project identity working copies W9, build-skew stop at the start (W9 review). `runtime/project-library.ts`: the
separations a start resumes (`resumeSeparations`) wait while a newer build's stop is in force, and run once the discovery
actor's `stop` region is `running` again; a library stopped meanwhile resumes none. The rows stay marked until then.

LibraryCatalog.tla does not model a row's separation mark or its recovery, and the wait only reads the discovery
actor's existing `stop` region (`writeStopBegan` / `writeStopEnded`), sending no new event. The journal, locks,
mutation phases and the access, discovery and recovery machines are unchanged. No action, guard, invariant or verdict of
the model changes.

```sha256
db575b87b578009f81b50b9a4a6b85ef1c8c3c3a79fd36c878f215392c5b5876  apps/libs/project-library/src/runtime/project-library.ts
```
