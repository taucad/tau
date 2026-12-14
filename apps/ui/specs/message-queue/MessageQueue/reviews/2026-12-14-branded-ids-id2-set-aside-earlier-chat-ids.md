Branded ids ID2 review fixes, set-aside narrowed to earlier chat ids. The queue store set aside any saved send whose
only faults were on its `start` or `cancel` chat id, whatever the value. It now sets a send aside only when every fault
is that chat id and the value is one an earlier build could have written: a string the earlier one-storage-path-segment
guard accepted and the chat id kind refuses. Any other unreadable item, an empty, path-like or non-string chat id or a
chat id fault beside another fault included, refuses and preserves the whole file, as before. This does not protect a
send from a newer build whose chat id kind is wider: an id that build accepts and this one refuses, inside the earlier
format, is still set aside here, so a future widening of the chat id kind must re-read the file's `setAside` list.

Set-aside items stay outside the model, which takes storage as well formed (README, storage corruption); the change
only moves more unreadable files to the refuse-and-preserve path the model already treats as outside it. The queue's
actions, guards, invariants and verdicts are unchanged and neither machine's states or events changed; the model is
unchanged and TLC was not run for this note.

```sha256
d4698e76a942e4567eb6eeb4b10428bc22105956411fedeeb95bdf053b644930  apps/libs/chat-ui/src/db/chat-message-queue-store.ts
```
