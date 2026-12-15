---
revisions: minor
---

`@taucad/revisions` declares `RevisionRequestId` and `revisionRequestIdSchema` (branded ids ID3): the id a revision verb is asked under, an opaque word of at most 128 characters. A host takes it from the caller and echoes it back over its channel, so it crosses a process boundary and is parsed where it arrives.
