---
runtime: patch
---

`@taucad/runtime` parses every content and action digest it reads from a wire, a machine store, a job contract or a compute cache with `@taucad/cache-core`'s digest schemas (branded ids ID4); they admit the same `sha256:` digests as before, and a refusal names the digest kind. The SQLite and IndexedDB compute engines now parse the digests a stored record and a discovery row hold. A record whose content or required-content digest does not parse is reported omitted as `missing` (before, an engine could return it as a hit carrying that text); a discovery row whose digest does not parse is skipped, and a fetch no longer lists its text in `omitted`. No build writes such a digest, so only a damaged store holds one, and the rows are kept as they were.
