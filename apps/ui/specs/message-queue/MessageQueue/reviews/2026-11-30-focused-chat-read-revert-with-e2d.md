The revert of #3091 merged with E2d (#3141): `acquire` no longer calls `markViewed` for a chat the person focused before its view mounted, so `chat-session-store.ts` is E2d's text without that block. `markViewed` only wrote the project's unread record (a read receipt through `#writeReceipt`, or a cleared legacy mark), which `MessageQueue.tla` does not model. Removing the call adds nothing to and removes nothing from `Queue`, and touches no command, acknowledgement, barrier, outbox move or `DropApplied` path. No action, invariant or verdict changes, so the model is unchanged and TLC was not run for this note.

```sha256
61850b6edd29ad5b955dd0c15a83338c2f41d139465a0af7bad6bdcb70b12149  apps/ui/app/services/chat-session-store.ts
```
