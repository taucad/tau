Project identity working copies W7. Only the comment above `#chatKeys` in `chat-session-store.ts` changes: two copies
now have distinct keys, share chat ids only when one is a byte copy of the other, and the views that read by chat id
alone are left for W8. No code, and so no action, guard or invariant of MessageQueue.tla, changes.

```sha256
8cee7256f54d24c21fdbd3969645c81fc0656602fd9749489cc9acd391a8dbcb  apps/ui/app/services/chat-session-store.ts
```
