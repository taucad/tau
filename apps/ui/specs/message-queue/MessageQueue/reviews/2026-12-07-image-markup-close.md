Image viewer mark up gains Close beside Save (taucad/tau#3404). In `chat-textarea.tsx` the composer's `renderMarkUp`
now takes a second callback, `onCancel`, and passes it to `DraftImageMarkup`; Close (or Escape with no open step) puts
the draft's annotations back as mark up opened them and returns to the image viewer. The change is confined to the
draft's annotations and attachments while the viewer is open: it sends no message, starts or cancels no delivery,
and reads or writes nothing the queue persists.

The model describes one chat's queue, delivery and persistence; editing a draft's annotations is not one of its actions.
No action, guard or invariant of MessageQueue.tla changes.

```sha256
44d9b6a4c695948c166029f689848255bf55cb4f830eaaba36674438ed2bcca6  apps/ui/app/components/chat/chat-textarea.tsx
```
