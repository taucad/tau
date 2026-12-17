---
parameters: patch
---

`@taucad/parameters` checks a manifest's dependency and source-file digests with `@taucad/cache-core`'s `contentDigestSchema` (branded ids ID4). It admits the same digest text as before; a source file's digest must now be a string, where a value that only printed as a digest (an array holding one) used to pass. No build writes such a value.
