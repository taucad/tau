---
host: patch
---

`@taucad/host`'s `history.diff` and the CLI verbs' `diff` refuse a value that is not a revision id with `INVALID_REVISION_REQUEST`, as every revisions request does (branded ids ID3), rather than throwing a bare parse error.
