---
project-core: minor
---

`@taucad/project-core/chat-id` declares the chat id kind (branded ids ID2): `ChatId`, `chatIdSchema`, which validates and brands, and `generateChatId`, which mints `chat_` and 21 letters or digits by parse. A chat id is opaque, because a terminal client names its own chat: 1 to 128 letters, digits and `. _ : -`, never a whole `.` or `..`. The kind lives in the project core so that every package that names a chat, the agent host included, names the same kind.
