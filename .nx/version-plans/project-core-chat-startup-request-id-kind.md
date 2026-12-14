---
project-core: minor
---

`@taucad/project-core/chat-id` declares a chat's startup request id kind (branded ids R6): `ChatStartupRequestId`, `chatStartupRequestIdSchema`, which validates and brands, and `generateChatStartupRequestId`, which mints `csr_` and 21 letters or digits by parse. A page mints the id and only the chat's record stores it, so its format is strict: `csr_` and 21 letters or digits. A startup request minted under the `req_` prefix it once shared with HTTP requests does not parse as one; a reader refuses such a stored startup request, for that chat alone, as it refuses any unreadable one, rather than run it.
