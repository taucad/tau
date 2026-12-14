Branded ids ID2 review fixes, set-aside narrowed to earlier chat ids. The queue store set aside any saved send whose
only faults were on its `start` or `cancel` chat id, whatever the value, so a send a newer build wrote naming a chat this
build does not know would have been taken from that build. It now sets a send aside only when every fault is that chat
id and the value is one an earlier build could have written: a string the earlier one-storage-path-segment guard
accepted and the chat id kind refuses. Any other unreadable item, an empty, path-like or non-string chat id or a chat id
fault beside another fault included, refuses and preserves the whole file, as before.

Set-aside items stay outside the model, which takes storage as well formed (README, storage corruption); the change
only moves more unreadable files to the refuse-and-preserve path the model already treats as outside it. The queue's
actions, guards, invariants and verdicts are unchanged and neither machine's states or events changed; the model is
unchanged and TLC was not run for this note.

```sha256
f2661e8a27333832557e1e105ed2bea3fc2509652386eb6814002e8eee1c2969  apps/libs/chat-ui/src/db/chat-message-queue-store.ts
```
