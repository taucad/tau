`latestTaskList` in `presentMessages` now holds the chat's latest task list from any agent, with the part that carries it: a native or Tau MCP `update_todos`, or an ACP agent's plan entries. It is still found by walking the transcript newest first with each message's answer cached by identity. `use-chat.tsx` changes only the field's type and comment. Both only read messages the fold already produced; nothing reaches the queue, a command, an acknowledgement, a barrier, the outbox move or `DropApplied`. No action, guard, invariant or verdict changes, so the model is unchanged and TLC was not run for this note.

```sha256
fd271e9270300eb5ca98e9ad449ab30b74b39431a552ece724673d432fa6f345  apps/ui/app/hooks/use-chat.tsx
d69b48bcb91a141dd67c61bce8ee989f698c06d70a9d7ee1abaa1aefbf75c600  apps/ui/app/services/chat-session-store.ts
```
