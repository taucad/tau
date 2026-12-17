---
build123d: patch
smlibpy: patch
picogk: patch
---

The build123d and smlibpy worker protocols and the PicoGK compute contract parse their content, action and scene digests with `@taucad/cache-core`'s digest schemas (branded ids ID4) instead of a local copy of the pattern. They admit the same digests as before.
