---
jobs: minor
---

`@taucad/jobs` takes `zod` `^4.1.0` as a new required peer dependency, the peer `@taucad/cache-core` now requires for its digest kinds (branded ids ID4). The artifact store and the coordinator check a job artifact's digest with `contentDigestSchema`, which admits the same digests as before.
