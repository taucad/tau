STO-25 E1a-R3 fix round 1: `external-change-ingest.ts` subscribes to a provider's optional `observeRecovery()` when it
admits a root, beside `observe()`, and releases it with the root. OPFS reports a replace its recovery completed from a
staged copy as a `modified` fact, a change no write call made, whether or not the engine has a FileSystemObserver.

Each such fact is taken as observer evidence first (`_takeDiscoveryEvidence`, before any filter, A2 d), then applied
through the same serialized `_applyExternalFacts` as a native fact. In the model it is one more observer notice for a
path: the index's directory is noted dirty exactly as for a native record, the evidence counters move the same way, and
no reading, verdict or audit step changes. A fact that cannot be applied is dropped as a native one would be, leaving
the root to its next reset or poll.

```sha256
f000b9de5f7a66c0de082d2c0a7e95fec5f7b7d6fc6eef8f45aadb42bf41d680  external-change-ingest.ts
```
