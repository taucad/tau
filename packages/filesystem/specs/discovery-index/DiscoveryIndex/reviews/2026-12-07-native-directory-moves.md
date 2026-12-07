`external-change-ingest.ts` no longer splits a native `moved` fact into endpoint events when its entry is a directory or
the observer did not report its kind: a `directoryCreated` would read as an empty directory, and an include filter
matches neither end. The parent of each projected endpoint is resummarized instead, which re-reads the subtree for
every watch that can see it, scoped to where the move happened. A move onto a Chromium swap name publishes no creation
for the swap file; its commit back to the real name publishes the write.

Evidence is untouched: `_takeDiscoveryEvidence` still notes both paths of every move before any filter (A2 d), and
discovery republishing is decided as before. Only the published change events differ, so no reading, verdict, counter
or audit step changes, and no modelled action changes.

```sha256
c7fb07eb340ba7c7a224eaa356fb9a157b37297d5ae05cf80c5ccf88644c0e8b  external-change-ingest.ts
```
