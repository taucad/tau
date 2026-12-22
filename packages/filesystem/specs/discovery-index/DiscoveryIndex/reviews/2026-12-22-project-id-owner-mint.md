Branded ids: `mintIdentity` in `project-directories.ts` now calls `generateProjectId()` from
`@taucad/project-core/project-id` where it called `generatePrefixedId(idPrefix.project)`. The owner's mint makes the same
`proj_` and 21 letters or digits and parses them as the project id kind before returning them, so the id an unmarked
project gets has the shape it had. The two imports the old call needed are gone. DiscoveryIndex.tla models the index's
reads, installs, clears and the evidence they take, never how an id is minted: no read, install, clear, counter or
verdict moves, and no modelled action changes.

```sha256
71659f0ff217bb0568e84204abe8d8cd9cb444b123277033c417df550c9722b2  project-directories.ts
```
