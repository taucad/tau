`chat-textarea.tsx` gains one effect: when a send on a collapsible (phone) composer finishes, `isSubmitting` going from true to false, it calls the composer's `handleTextareaRelease`, which moves focus off the composer and folds it unless the editor kept focus. The effect reads the submit's end; it does not start, hold, queue, replay or cancel a send, and it changes no draft, command identity, acknowledgement, barrier, outbox move or `DropApplied`. No action, guard, invariant or verdict changes, so the model is unchanged and TLC was not run for this note.

```sha256
f6cf983776693241077134baef40da549a0bd9d7c9f6a14efced4a6ffc51225c  apps/ui/app/components/chat/chat-textarea.tsx
```
