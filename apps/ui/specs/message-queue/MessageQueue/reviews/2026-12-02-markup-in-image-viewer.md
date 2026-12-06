Image mark up moves into the image viewer. The model is unchanged.

```text
chat-textarea.tsx no longer renders its own mark up dialog. Its `useComposerMarkUp` hook now hands the attachment
rail a `renderMarkUp` function, and the rail's image viewer shows the draft image's mark up in place. The hook lost
its owner state; mark up still reads and writes the same draft annotations through the same draft actions.

MessageQueue.tla starts at the submitted gesture (`Persist`). It does not model how the person edits a draft's
pictures or comments before sending. Nothing here touches `onSubmit`, the send command, the delivery lock or
persistence, so no action, guard or invariant changes.
```

```sha256
7863979fe8715850d0172390acc2305ae092cc368b996034c0cd4aa700651b02  apps/ui/app/components/chat/chat-textarea.tsx
```
