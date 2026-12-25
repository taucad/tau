Branded ids GI2: the pending project commit in `project-directories.ts` names its import staging by the operation id kind,
read as a `StoredOperationId` so the stagings earlier builds named are still found, and the module mints a new project id
through the kind's one mint. The staging's directory name, the schema's other fields and every write are unchanged.
DiscoveryIndex.tla models the index's reads, installs, clears and the evidence they take, never an operation or a
project id: no read, install, clear, counter or verdict moves, and no modelled action changes.

```sha256
1f0041392096be85228e37cafe247ded94d98302b6c807e0794299a4ae2044ca  project-directories.ts
```
