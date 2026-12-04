`presentMessages` in `chat-session-store.ts` gains one more read-only field, `latestTaskList`: the chat's latest showable `update_todos` part, found by walking the transcript newest first with each message's answer cached by identity. `use-chat.tsx` exposes it as `CombinedChatState.latestTaskList` through the same `getMessagePresentation` read as `turnGroups`. Both only read messages the fold already produced; nothing reaches the queue, a command, an acknowledgement, a barrier, the outbox move or `DropApplied`. No action, guard, invariant or verdict changes, so the model is unchanged and TLC was not run for this note.

```sha256
d60e70229bb1db0e005e81e5e4bf904512266263912ea01f53d28fd966953246  apps/ui/app/hooks/use-chat.tsx
fbdff7d97aee8200aa476fd9be873783f6723bab10908a9e7b0eac863f9ac660  apps/ui/app/services/chat-session-store.ts
```
