---
agent-host: patch
---

A tool call written after a `sequential` tool's call in the same response is no longer started while the response is still arriving. The batch already ran in call order, but a parallel call was dispatched the moment the stream completed it wherever it sat, so a write placed after an `export_model` could land before the export read its source. It now starts at its own position. `HostToolDefinition.executionMode` documents the wider meaning of `sequential`: a tool whose answer depends on the writes of the same response is sequential too. Calls written before the first sequential call, and batches with no sequential call, start early as before.
