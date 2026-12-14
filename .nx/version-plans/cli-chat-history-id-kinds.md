---
cli: patch
---

`tau agent` and `tau tui` mint the id of the message a prompt starts with by the agent host's `generateMessageId`, so it carries the `MessageId` kind (branded ids ID2) and its `msg_` prefix rather than a bare UUID. A message id, like a turn id and a tool-call id, is opaque: any characters, 1 to 8192 of them.
