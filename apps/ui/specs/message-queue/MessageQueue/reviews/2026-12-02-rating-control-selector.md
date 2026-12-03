The rating control reads whether a turn's run is ratable through `selectRatableRun` in `#services/chat-rating.js`, inside the chat selector, so a change of the chat's projection wakes it (chat reconnect charter W7, D10). `chat-session-store.ts` changes only `ratableRun`: its body moved to that selector unchanged, and the method is removed, since no production code called it and its tests read the selector over `getProjection`. Rating reads the projection and writes a page-local record and the project host's `rated` callback; it never reached the queue, a command, an acknowledgement, a barrier, the outbox move or `DropApplied`. No action, guard, invariant or verdict changes, so the model is unchanged and TLC was not run for this note.

```sha256
5dd50ff2a48e695894e3f3aa11086c651d2b6c70d5dc603d05e0db57497001ed  apps/ui/app/services/chat-session-store.ts
```
