---
agent-host: minor
---

Breaking: `createBrowserChatStore`'s OPFS log leg takes the project's `.tau/chats` directory as `{ kind: 'opfs', chats }` instead of the project directory as `{ kind: 'opfs', directory }`. The worker that hosts the agent can then write only chat records, never a project file around the filesystem's write seam (STO-25 E1a). Paths inside it are the chat's own: `<chatId>/events.jsonl`, `<chatId>/attachments/...`. A path outside `.tau/chats` is refused `STORAGE_PATH_INVALID`.
