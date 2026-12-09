---
picogk: patch
---

PicoGK compute reuse costs less on every build. The worker now decodes a preloaded record only when the program looks it up, so records a build never uses cost no decode. The worker keeps the records it validated between builds, and the plugin stops rewriting their files: a preload names the worker's session and sends only the records the worker does not hold, while the worker reports any reference it cannot resolve so the next build sends that file again. Records already validated are not hashed again by the plugin, its preload self-check or the worker. Output bytes are unchanged. The worker change takes effect once the Tau PicoGK layer is rebuilt and re-pinned; until then the plugin sends every file as before.
