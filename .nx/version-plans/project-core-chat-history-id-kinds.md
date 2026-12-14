---
project-core: minor
---

`@taucad/project-core/chat-history-id` declares the id kinds a chat's history holds (branded ids ID2): `MessageId` with `messageIdSchema` and `generateMessageId`, which mints `msg_` and 21 letters or digits by parse; `TurnId` with `turnIdSchema` and `turnIdOf`, which names the turn a user message opens; and `ToolCallId` with `toolCallIdSchema`. Each schema validates and brands. All three are opaque, because clients, the agent host and model providers mint them in many shapes: any characters, 1 to 8192 of them, because older builds wrote them as any non-empty string, so every id history already holds parses and no stored row is refused for its id.
