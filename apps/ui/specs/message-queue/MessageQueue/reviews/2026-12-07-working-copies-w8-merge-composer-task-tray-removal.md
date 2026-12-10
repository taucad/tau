Project identity working copies W8, merged with `main` after the composer task tray removal
(`2026-12-07-composer-task-tray-removal.md`). `use-chat.tsx` and `chat-session-store.ts` now carry both changes: the
session no longer holds or writes the tray memory and the chat view no longer reads it, while every view and store read
keeps W8's per-copy chat key (`{ routeKey, chatId }`, reviewed in `2026-12-06-working-copies-w8-chat-views.md`). The
removal deletes a field and its getter; it neither sends a message, starts or cancels a delivery, nor reads or writes
anything the queue persists, and W8's keying of turn admission and the RPC ledger is unchanged by it.

No action, guard or invariant of MessageQueue.tla changes, so the model is unchanged and TLC was not run for this note.

```sha256
e162642dcbf605b3d2833579a728340be66eb6d3d5df99212cc0759e0a649462  apps/ui/app/hooks/use-chat.tsx
917e8902d6344d73ac97aa457b92d4e55fd80e661d966e50f13aab1442171091  apps/ui/app/services/chat-session-store.ts
```
