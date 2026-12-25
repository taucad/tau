Branded ids in the applications. The chat session store, its machine, the outbox gate, the turn admission and the chat
client now type the ids they pass: a session's project is its route key (`WorkingCopyId`), a turn's run and a stop's
target are stored run ids, an approval is an `InterruptId`, and the entry being sent or moved is a `MessageId`.

Read against MessageQueue.tla, almost every line differs in its type alone. Four places read a value:

- The store binds a live project session only under a key that is a route key. The sessions store mints or parses every
  key it publishes, so no session is skipped.
- `pinnedElsewhereOf` names no computer when the stored placement holds none this build can read. The entry stays pinned.
- The model attempt lookup waits when it is asked about no attempt. Nothing asks while none is pending.
- Turn admission skips the credit estimate for a stored model that names no route. No estimate was published for one
  before either, so the turn went on in silence, as it does now.

No send, claim, settle, withdraw or retry changed its guard, order or write: the outbox record's fields and the gate's
branches are as they were. The model is unchanged, and TLC was not run for this note.

```sha256

```
