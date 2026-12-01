The revert of #3091 merged again with main, now with #2902 and Send now's supersede (#3165). `chat-session-store.ts` is main's text without the block in `acquire` that called `markViewed` for a chat focused before its view mounted. #3165's `supersede: true` on the steer cancel, and its retry without the field after `COMMAND_UNREADABLE`, are kept unchanged and were already reviewed in `2026-11-30-send-now-supersede.md`. The call that is removed only wrote the project's unread record through `#writeReceipt`, and `MessageQueue.tla` does not model that record. It never reached the steer path, a cancel, the queue, a command, an acknowledgement, a barrier, the outbox move or `DropApplied`. No action, guard, invariant or verdict changes, so the model is unchanged and TLC was not run for this note.

```sha256
86e604ce6c103febfa6dc336fdf1192833fe749efe4f2c36b95b184680447842  apps/ui/app/services/chat-session-store.ts
```
