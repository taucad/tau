---
host: patch
---

`@taucad/host` records the tool call an external agent's question names by the `ToolCallId` kind (branded ids ID2). A Grok native question takes the kind's opaque format, 1 to 8192 characters, where it accepted at most 256; an elicitation whose tool-call id does not parse, one over 8192 characters, is declined as an over-long id was before, so every recorded ask keeps the id its transcript card finds it by. `questions.yaml` is now read ask by ask, an unreadable ask being skipped for display and kept on disk.
