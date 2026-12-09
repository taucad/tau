The composer task tray is removed (chat task card blueprint D7). With it goes the per-device memory of the trays a chat
showed (`composerTrays`, `rememberedComposerTrays`, U10): the session no longer reads or writes that memory, and
`#settleTranscript` only latches the transcript settled, after the same check that an empty transcript waits for the
scan of other devices' history and this device's log (I21). `useChatSelector` no longer exposes the remembered trays.

The model describes one chat's queue, delivery and persistence; the tray memory was layout state beside them and none
of its actions read it. No action, guard or invariant of MessageQueue.tla changes.

```sha256
78fbd7044b5c362187adb03b44a5e3dda20b4c6c1ffbbb1f54d0a6b513d1eaa8  apps/ui/app/hooks/use-chat.tsx
e2c6dd2861093c8307bb324dd7164365d6e5c270f62e98a4e9a68196ce48d6b4  apps/ui/app/services/chat-session-store.ts
```
