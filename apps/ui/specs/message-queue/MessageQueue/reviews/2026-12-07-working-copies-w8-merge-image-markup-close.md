Project identity working copies W8, merged with main after taucad/tau#3404. `chat-textarea.tsx` now carries both
changes at once: the composer's ACP snapshot reads the store by its session's key (`session?.activeChatKey`, W8's
per-copy read, reviewed in `2026-12-06-working-copies-w8-chat-views.md`), and the composer's `renderMarkUp` takes
`onCancel` for the image viewer's Close (reviewed in `2026-12-07-image-markup-close.md`). The two edits touch different
lines and neither reads the other: the snapshot read chooses which copy's chat the composer shows, and Close restores a
draft's annotations while the viewer is open. Neither sends a message, starts or cancels a delivery, or reads or writes
anything the queue persists.

No action, guard or invariant of MessageQueue.tla changes, so the model is unchanged and TLC was not run for this note.

```sha256
c5e9cafa3e9b1853846a773a8f03ad66ea3a16a658d6d0e1eb7fd1efcecb4c0b  apps/ui/app/components/chat/chat-textarea.tsx
```
