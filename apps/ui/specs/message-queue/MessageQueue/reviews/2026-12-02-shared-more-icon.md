`chat-message-queue-view.tsx` draws its row menu trigger with the shared `MoreIcon` from `@taucad/ui/components/more-icon` instead of lucide's `MoreVertical`. Only the imported glyph changes: the trigger, its label, its menu items and their handlers are the same, and nothing reaches the queue, a command, an acknowledgement, a barrier, the outbox move or `DropApplied`. No action, guard, invariant or verdict changes, so the model is unchanged and TLC was not run for this note.

```sha256
9acc4b0756ec57cd3325a6e0c195dffc84b8da7c75ef008de306d891eab36332  apps/libs/chat-ui/src/components/chat-message-queue-view.tsx
```
