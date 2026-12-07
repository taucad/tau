---
revisions: minor
---

A copy made outside Tau can be released from its hold, separated into a project of its own, and its unlisted linked checkouts reconnected (project identity working copies W9).

- `ProjectRevisions.keepInSync()` (and `RevisionActors.keepInSync`) is **Keep in sync** with the original: under the copy's own lock, it restores the remote the copy's hold record names when that remote is the project's own cloud repository, gives a copy with no record device one, deletes the record (`deleteCloudHold`, exported) and reads the remote afresh. A copy that is not held is left as it is.
- `ProjectRevisions.separateCopy(projectId)` is the revisions half of **Make a separate project**: it rewrites the hold record with no remote and the new `separated` field naming the project the copy becomes, removes the cloud remote and rotates the record devices. The first open under that project deletes the record; an open under any other keeps the copy held. `CloudHoldRecord` gains `separated`.
- Two clients of one shared folder (two browser profiles, a browser beside a native host) can take a copy's first-open step at once: the step converges instead of excluding. It adopts a hold record another client wrote meanwhile, keeps the remote any record names, and the record-device file keeps every device: each minted device has an empty `.git/ops-device.<id>` marker of its own, read as one of the copy's own, and every write of `.git/ops-devices.json` keeps as retired any device the file named that it replaces.
- `RevisionPort.reconnectCheckouts` (new, optional; both ports) and `ProjectRevisions.reconnectCheckouts()` are the person's **Reconnect** of the linked checkouts a copy keeps unlisted: a tree whose marked owner no longer exists is taken without a shared record device and claimed from that owner. A tree another existing copy holds, or one whose marker cannot be read, stays unlisted.
- `RevisionStatusProjection` gains `held?: true`: the projection a host or worker publishes says the copy is held, so a page can offer Keep in sync and Make a separate project.
