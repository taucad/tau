Project identity working copies W7. `project-directories.ts` takes the route a committed pending directory mounts at
from the journaled row key (`routeId`, checked as a pair with the project id), and falls back to the project id's
migrated key only for a journal written before W7. An identity write invalidates and announces the path under every
route staged on its directory (`routesAt`), since a minted route no longer spells the project id; a directory no route
binds yet names its migrated route as before.

The model's index is keyed by directory and the evidence it takes is a directory's identity; which logical route names
the evidence's path is outside it, and every route of the directory now receives the same evidence the one route did.
No action, guard or invariant of DiscoveryIndex.tla changes.

```sha256
30c2f793c4df492fe5c1edf1e17de9e91810e70e4f2eeaa9166ec967c5ed15fe  project-directories.ts
```
