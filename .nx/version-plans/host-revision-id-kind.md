---
host: patch
---

`@taucad/host` parses the revision id of every revisions request (restore, undo merge, resolution and publish) with the `RevisionId` kind before it reaches the revision machines (branded ids ID3), so a request naming a value that is not a revision id is refused at the request rather than inside a machine.
