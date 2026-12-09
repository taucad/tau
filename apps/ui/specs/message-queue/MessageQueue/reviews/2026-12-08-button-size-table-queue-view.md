Button size table (taucad/tau#3454). In `chat-message-queue-view.tsx` the reorder handle, Send now, Delete and Options
buttons now take their 14 px icon size from Button's `glyph='sm'` instead of a `size-3.5` class on each icon. The drawn
size of every icon is unchanged, and no handler, disabled state, label or element changes. No edit sends a message,
starts or cancels a delivery, reorders the queue, or reads or writes anything the queue persists.

No action, guard or invariant of MessageQueue.tla changes, so the model is unchanged and TLC was not run for this note.

```sha256
1127d2f4f60feaa0a6d047ae6cab4f2ca9d003e2b9288d658a97160bea2c14c2  apps/libs/chat-ui/src/components/chat-message-queue-view.tsx
```
