Project identity working copies W8, I1 and audit rows 6 and 30. `machines/library-access.machine.ts` no longer answers
`conflict` when a discovery pass lists more than one directory under the route's project id. Every copy of a shared id
is a `valid` working copy, and the no-library-database listing gives each such directory a session key derived from its
locator, so no entry status names a copy of a shared id any more. The remaining classification (`valid` reads the
library state, `route-blocked` answers `unavailable`, otherwise the route config is classified against the pass) is
unchanged.

LibraryCatalog.tla does not model a duplicate id or the `conflict` answer: access abstracts discovery to the presence or
absence of the route's own entry. No action, guard, invariant or verdict of the model changes.

```sha256
7580397cb505b35d85a32e2f8dc6475231e3549914309fadc0a59daf9f301367  apps/libs/project-library/src/machines/library-access.machine.ts
```
