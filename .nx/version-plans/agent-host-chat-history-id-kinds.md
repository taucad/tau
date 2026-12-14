---
agent-host: minor
---

`@taucad/agent-host` names the ids a chat's history holds by their kinds (branded ids ID2). `@taucad/agent-host/wire` re-exports `MessageId`, `TurnId` and `ToolCallId` from `@taucad/project-core/chat-history-id`, with `messageIdSchema`, `generateMessageId`, `turnIdSchema` and `toolCallIdSchema`. Every log row, provider message, command payload, live event, frame, settlement and `TurnAttemptKey` that names a message, a turn or a tool call carries its kind, and the host's ports (`HostToolInvocation`, `HostRun`, the model transport's tool-input events) take them, so a caller parses an id it did not mint with the kind's schema.

All three formats are opaque: 1 to 512 characters, none a control character or a line break. Every shape the page, a terminal client, the agent host and the model providers have minted parses, so no history row is refused for its id. What changes is at the edges: an id that is empty, longer than 512 characters or holds a control character or a line break is refused at the wire, and a stored row holding one is kept as an opaque row, as any row this build cannot read is. The model transport parses a provider's tool-call id where the stream becomes Tau's, and a safeguard reminder's id names at most the first 256 characters of its signature so it stays within the bound.
