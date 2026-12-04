`latestTaskList` in `presentMessages` now holds the chat's latest task list from any agent, with the part that carries it: a native or Tau MCP `update_todos`, or an ACP agent's plan entries. It is still found by walking the transcript newest first with each message's answer cached by identity. `use-chat.tsx` changes only the field's type and comment. Both only read messages the fold already produced; nothing reaches the queue, a command, an acknowledgement, a barrier, the outbox move or `DropApplied`. No action, guard, invariant or verdict changes, so the model is unchanged and TLC was not run for this note.

```sha256
fcfee453c4760bc8658159151af55856c4e6b28a3e709d403036bb52720b8b8d  apps/ui/app/hooks/use-chat.tsx
ed3caa898f812efd5be8cc5b5f18172fc0cffef0d2ceefb94096705907e53527  apps/ui/app/services/chat-session-store.ts
```
