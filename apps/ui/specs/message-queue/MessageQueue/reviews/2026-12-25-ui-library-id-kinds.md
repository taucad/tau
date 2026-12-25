Branded ids in the queue's own library and in what the store keeps of a queued send. The outbox record, its machine and
its view name an entry by its `MessageId` and its run by a `RunId`. A record's `afterRunId` and `afterTerminalRunId` are
stored run ids, which read every text an earlier build wrote.

Read against MessageQueue.tla, three places differ in more than a type:

- `requestTurn` parses the gesture's message id before it hands the entry to the outbox. The record's own schema refused
  the same text at the write, so nothing that was queued before is refused now.
- A handed-off send keeps its queue id beside its message, and the strip leaves out the entry of that id. The record
  admits an entry only when its id is its message's, so it is the same entry.
- Turn admission parses the model's route for the words of a refusal alone.

No send, claim, settle, withdraw or retry changed its guard, order or write. The model is unchanged, and TLC was not run
for this note.

```sha256

```
