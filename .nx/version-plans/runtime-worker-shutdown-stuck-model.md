---
runtime: patch
cli: patch
---

A worker client's `shutdown()` ends its thread even while a model there never returns. It waited for the thread's answer without a limit, so the thread kept running, and `tau mcp` took its whole four-second grace to exit. It now waits three seconds, longer than a live worker needs to finish its publications, and `tau mcp` sends its last telemetry during that wait.
