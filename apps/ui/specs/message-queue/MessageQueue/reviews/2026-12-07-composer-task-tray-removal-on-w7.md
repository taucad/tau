The composer task tray removal (`2026-12-07-composer-task-tray-removal.md`) merged with `main` after the working copies
W7 chat keys change. The store text is both changes together: the session no longer holds or writes the tray memory,
and `#settleTranscript` only latches the transcript settled after the same I21 check, now under W7's chat keys. Neither
change touches the queue, its delivery or its persistence. No action, guard or invariant of MessageQueue.tla changes.

```sha256
3faa5770ad84aafff35c4f2e10c7c74b7f3c28d19153e09906980e2a039f69e9  apps/ui/app/services/chat-session-store.ts
```
