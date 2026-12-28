---
runtime: minor
---

A kernel's `render` may return a `digest`, its own name for the content it returned. The runtime then answers a repeated render of the same inputs with the bytes it already holds instead of reading, verifying and copying the stored artifact, which took about 0.4 s for a 37 MB model. The digest reaches the client on `artifact.digest`. The runtime never looks an artifact up by it, and kernels that give none are unaffected.
