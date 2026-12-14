---
host: minor
---

`@taucad/host` names the messages, turns and tool calls of a chat by the agent host's `MessageId`, `TurnId` and `ToolCallId` kinds (branded ids ID2). The ACP session parses the ids it mints and the tool-call ids a vendor agent sends; a vendor id no tool-call id parses is recorded under the same stand-in an empty id already was. The host-local MCP endpoint parses a client's tool-call id before the call reaches the registry and refuses one it cannot read with `INVALID_TOOL_CALL_ID`; the ids Tau's MCP server mints all parse. All three formats are opaque: any characters, 1 to 8192 of them.
