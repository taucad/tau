Branded ids ID2, review fixes. The queue store no longer refuses a whole saved record for one item it cannot read:
each saved item is parsed on its own, the readable ones are the queue, and an item the item schema refuses (a send
queued under the `req_` request id before run and command ids had their own kinds, OQ-B5) is set aside in the file's
`setAside` list, kept as it was written, never delivered and never handed out by `read`. A file that is not a queue
record at all is still refused whole and preserved, as before. So a chat, or a project's pending record, with one such
item takes a new send, move, acknowledgement and `end` again instead of failing every one until the chat is removed.
Set-aside items are outside the model, which takes storage as well formed (README, storage corruption); the items the
model sees, and every action on them, are unchanged.

`startupRunIdOf` now derives a startup request of another shape (an earlier version's UUID) to the same run on every
load, from its last 21 letters and digits, where it minted a fresh run each time: a reload re-sends the same start key,
as Deliver's idempotence assumes. Send now refuses over a run an earlier version recorded only while that run is live;
over one that has ended it writes its steer as it would with no run, the case the model already has.

The queue's actions, guards, invariants and verdicts are unchanged and neither machine's states or events changed; the
model is unchanged and TLC was not run for this note.

```sha256
d8d32c1485c57b08f614b06c4a56de2bf8c8fe65e408da5e928b82d8c2e1fef6  apps/libs/chat-ui/src/db/chat-message-queue-store.ts
678efb20cd381dcc2bed4df1350ec117a93db40c036951950216920d225529db  apps/ui/app/services/chat-session-store.ts
```
