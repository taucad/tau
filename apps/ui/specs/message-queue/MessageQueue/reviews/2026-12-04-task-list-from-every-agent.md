`latestTaskList` in `presentMessages` now holds the chat's latest task list from any agent, with the part that carries it: a native or Tau MCP `update_todos`, or an ACP agent's plan entries. It is still found by walking the transcript newest first with each message's answer cached by identity. `use-chat.tsx` changes only the field's type and comment. Both only read messages the fold already produced; nothing reaches the queue, a command, an acknowledgement, a barrier, the outbox move or `DropApplied`. No action, guard, invariant or verdict changes, so the model is unchanged and TLC was not run for this note.

```sha256
c187efd987e35b7d635a28b685aa7a2e721daccfad7fadc123cf1c03d1e409e9  apps/ui/app/hooks/use-chat.tsx
6720c477b90f59b88534b4c611679630dd91c82744dcbdcf20e33840e370b169  apps/ui/app/services/chat-session-store.ts
```
