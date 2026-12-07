`external-change-ingest.ts` publishes a native `moved` fact that names its previous path as the exact events of its
endpoints: the previous path deleted and the new one created, on every mount projecting either. A previous path no fact
is ingested for (a checked write's staging under the root's `.tau`), workspace app state or a Chromium swap file is no
endpoint, so such a move is a write of its destination alone and its source is neither refreshed nor invalidated. Only
a move without a previous path, or one neither of whose endpoints any mount projects, still resummarizes the root.

Evidence is untouched: `_takeDiscoveryEvidence` still notes both paths of every move before any filter (A2 d), and a
move still republishes discovery when an endpoint it keeps is discovery-relevant or its destination is unmounted. A
source dropped as no endpoint is never discovery-relevant (app state, the control plane, the index's files), or is a
swap name whose destination in the same directory is relevant whenever it was, so no reading, verdict, counter or
audit step changes, and no modelled action changes.

```sha256
a07a1f400536a6564a4d5ea67b72afee59002f48970eb93a02856c1d8c0c86bd  external-change-ingest.ts
```
