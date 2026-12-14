---
host: minor
---

`@taucad/host` takes the agent host's `ChatId` kind (branded ids ID2) where it names a chat: `saveChatAttachment`, `createAcpMediaStore`, the run reporter, the ACP sessions and the host-local MCP endpoint's capability claims, which parse their chat id with `chatIdSchema`. A capability minted by an earlier host for a chat id the schema refuses is refused as an unreadable capability; every chat id the Tau UI mints parses, so its capabilities keep working across an upgrade.
