---
runtime: minor
middleware: minor
---

A kernel's `render` may return `reusable: false` when the content depends on more than the source, parameters and options, such as a fallback after a transient failure. `Artifact` carries the mark to middleware, and `geometryCache` delivers that answer without storing it. The mark reaches clients with the rendered artifact.
