---
host: minor
---

`@taucad/host` parses the chat a revisions request names as a `ChatId` (branded ids ID3): a `followChat` or `pullRemote` request whose `chatId` is not a chat id is refused with `INVALID_REVISION_REQUEST` before it reaches the revision root. A `pullRemote` that names no chat still pulls.
