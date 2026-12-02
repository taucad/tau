The rating control reads whether a turn's run is ratable through `selectRatableRun` in `#services/chat-rating.js`, inside the chat selector, so a change of the chat's projection wakes it (chat reconnect charter W7, D10). `chat-session-store.ts` changes only `ratableRun`: its body moved to that selector unchanged, and the method now returns the selector over the chat's projection, for its remaining callers in tests. Rating reads the projection and writes a page-local record and the project host's `rated` callback; it never reached the queue, a command, an acknowledgement, a barrier, the outbox move or `DropApplied`. No action, guard, invariant or verdict changes, so the model is unchanged and TLC was not run for this note.

```sha256
c50f1894aa657f6a9f47f7014700c20b47b351b312c06ead699e8a9f9f0cb144  apps/ui/app/services/chat-session-store.ts
```
