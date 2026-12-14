---
project-core: minor
---

`@taucad/project-core/chat-history-id` declares the id kinds a chat's history holds (branded ids ID2): `MessageId` with `messageIdSchema` and `generateMessageId`, which mints `msg_` and 21 letters or digits by parse; `TurnId` with `turnIdSchema` and `turnIdOf`, which names the turn a user message opens; and `ToolCallId` with `toolCallIdSchema`. Each schema validates and brands. All three are opaque, because clients, the agent host and model providers mint them in many shapes: 1 to 512 characters, none a control character or a line break, so every id history already holds parses.
