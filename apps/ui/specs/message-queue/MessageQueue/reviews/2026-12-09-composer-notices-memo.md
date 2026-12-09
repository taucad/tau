Composer notices off the keystroke path (editor layout performance R10). In `chat-textarea.tsx` the placement notice,
the run-elsewhere notice and the approval banner now render through `ChatComposerNotices`, a memoized component with no
props, instead of as plain children of `ChatTextarea`. They render under the same condition as before, keep their
markup and order, and still update from their own context and store subscriptions. Only how often they render changes:
no longer once per keystroke. No edit sends a message, starts or cancels a delivery, reorders the queue, or reads or
writes anything the queue persists.

No action, guard or invariant of MessageQueue.tla changes, so the model is unchanged and TLC was not run for this note.

```sha256
2154db71fd01b2aea4e084f468a67e470a78c9776904a6a56ef0c7f537ab6167  apps/ui/app/components/chat/chat-textarea.tsx
```
