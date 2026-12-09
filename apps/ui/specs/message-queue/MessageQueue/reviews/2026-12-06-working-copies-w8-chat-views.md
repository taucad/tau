Project identity working copies W8. The turn admission and the RPC ledger are keyed by the working copy's chat, `(routeKey, chatId)`, instead of the chat id alone: `chatSessionMachine` hands its admission actor the route key it was started with (`context.projectId`, the session's route key) beside the chat id, `chat-host-binding` publishes and finds each copy's admission under that pair, and `chat-session-store.ts` asks for `chatTurnAdmit(session.key)` in the outbox gate, the pending seed and the resume offer, and clears a copy's admission and ledger when that copy's session is disposed rather than when the last copy of the chat id goes. The views (`use-chat.tsx`, the turn host, the queue strip, the composer's ACP snapshot) read the store by their session's key, so a view of one copy never reads the other copy's chat of the same id. Listeners stay per chat id, as before. The queue's actions, guards and invariants model one chat's queue, its commands, acknowledgements, barriers, the outbox move and `DropApplied`; which copy's admission a gesture reaches was never a variable of the model, and within one copy every admission, command and acknowledgement is unchanged. No action, guard, invariant or verdict changes, so the model is unchanged and TLC was not run for this note.

```sha256
ab684d9e575bd18b189dda18496752f526db778c89e2e66b7224b347e0b24ed1  apps/ui/app/chat-clients/chat-turn-host.tsx
4838bbed788985c853993855b0ed31fcad138de7db87cd25d71c0a8d00295313  apps/ui/app/components/chat/chat-message-queue.tsx
b56e5c397d17abb54e09ab02ccd456279da9f0d971099249d20277e2f2d81638  apps/ui/app/components/chat/chat-textarea.tsx
2453afc2363b63ffb817c7439236391025c33335a559e83a43bde9b8808d1054  apps/ui/app/hooks/use-chat.tsx
4cbc762d8cf2c7b810bc64370e5c6e279984cc83f06b6577f758798350bce360  apps/ui/app/machines/chat-session.machine.ts
477b30065cf8f0c0efeff3b418f1e392c19927cf6336cd1dbbe0aeb7b3279c9e  apps/ui/app/services/chat-session-store.ts
```
