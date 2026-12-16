---
revisions: minor
---

`readRevisionDiff(port, from, to)` takes `from` and `to` as `RevisionId`s (branded ids ID3): a caller parses the ids it was handed where they arrive, so the read itself no longer throws a parse error for a value that is not a revision id.
