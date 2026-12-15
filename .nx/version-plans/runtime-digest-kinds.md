---
runtime: patch
---

`@taucad/runtime` parses every content and action digest it reads from a wire, a machine store, a job contract or a compute cache with `@taucad/cache-core`'s digest schemas (branded ids ID4); they admit the same `sha256:` digests as before, and a refusal names the digest kind. The SQLite and IndexedDB compute engines now parse the digests a stored record and a discovery row hold: a record whose content or dependency digest does not parse is reported omitted as `missing` and a discovery candidate that does not parse is skipped, as a miss, which is what such an entry already came to when its digest was recomputed. The rows are kept as they were.
