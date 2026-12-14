---
host: patch
---

`@taucad/host` records the tool call an external agent's question names by the `ToolCallId` kind (branded ids ID2). A Grok native question takes the kind's opaque format, 1 to 8192 characters, where it accepted at most 256; an elicitation's tool-call id that does not parse is left off its ask, whose card then finds the ask by its questions, rather than failing to record it.
