---
runtime: patch
---

`compileWasmStreaming` and `loadWasmBinary` now retry a fetch that carries a registered integrity and rejects, once, with `cache: 'reload'` and the same integrity. A stored copy that fails its integrity check, in a service worker or the HTTP cache, no longer fails the load: the retry asks past every cache. A URL with no registered integrity is fetched once, as before.
