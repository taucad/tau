---
host: patch
---

`@taucad/host` parses a revisions request's caller-chosen `requestId` as a `RevisionRequestId` and refuses one that is not with `INVALID_REVISION_REQUEST` (branded ids ID3); a request with none is given a minted one, as before.
