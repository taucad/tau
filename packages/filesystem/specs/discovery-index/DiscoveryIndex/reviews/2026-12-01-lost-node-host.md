Moved from the note main added above `EXTENDS` (taucad/tau#3190), which this module no longer keeps since it takes
review files:

Lost node host (2026-11-30, served-folder TS-2): when the node filesystem channel closes, `provider-registry.ts`
names the node roots whose providers it disposed, and `external-change-ingest.ts` releases each one's observation
and publishes it `unreachable` (Home is left as it is). A re-check admits it again through the existing path,
which colds the root's index (`cold(root, 'reset')`), so nothing the dead host reported is trusted. No new
evidence reaches the index: every action and verdict is unchanged.

```sha256
e26973e04eb8d71346726b9d1a14730c883a03ceb8fe48c50af970a25c6d8f0d  external-change-ingest.ts
c81b8af36261dc7e91a4a3dc4c1132774d792ca6bbe8a460b94ceb30476dd0e7  provider-registry.ts
```
