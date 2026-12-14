Branded ids ID2, second review fixes. The queue store sets aside only a send an earlier version queued: an item with
exactly the earlier item's fields whose run, and any command, is keyed by a `req_` request id (OQ-B5). Any other item
the item schema refuses, such as one a newer build wrote with a field this build does not know, refuses the whole saved
file again and preserves it, as before the set-aside list existed, so a tab of this build never moves a newer build's
queued send out of the queue that build reads. `read` now also reports how many items the file sets aside, as a count
that is never saved; `update` drops it before validating, so a record read back writes no count.

Set-aside items stay outside the model, which takes storage as well formed (README, storage corruption); the items the
model sees, and every action on them, are unchanged. A refused file is the storage-corruption case the README already
places outside the model. The queue's actions, guards, invariants and verdicts are unchanged and neither machine's
states or events changed; the model is unchanged and TLC was not run for this note.

```sha256
d5ced541ad4756d33aa84148be18f8de8558cde53bc56dd255b78cb44918f9f3  apps/libs/chat-ui/src/db/chat-message-queue-store.ts
```
