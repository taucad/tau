---
cli: patch
---

`tau agent` and `tau tui` mint the id of the message a prompt starts with by the agent host's `generateMessageId`, so it carries the `MessageId` kind (branded ids ID2) and its `msg_` prefix rather than a bare UUID.
