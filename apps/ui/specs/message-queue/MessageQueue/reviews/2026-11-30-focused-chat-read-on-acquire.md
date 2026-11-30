When a chat that the person focused before its view mounted is acquired, `acquire` now calls `markViewed` for it, as long as the document is active and the chat reads unread. Until now the receipt was dropped when the focus came before the view mounted (#2988). `markViewed` only writes the project's unread record (a read receipt or a cleared legacy mark). Nothing enters or leaves `Queue`, no command, acknowledgement or barrier is touched, and no action or verdict changes.

```sha256
ecc9b7ddc74b1da02796ea09fb63a6aa9ab418c5743d9b02acf226b17e0173eb  apps/ui/app/services/chat-session-store.ts
```
