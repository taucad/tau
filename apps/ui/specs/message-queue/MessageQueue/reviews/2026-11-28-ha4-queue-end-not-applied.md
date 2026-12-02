HA4: a queued send the host answers applied with nothing to do ends without a receipt.

```text
HA4 (2026-11-28, host-attachment reliability HA-I4): the queue store gains `end(id, commandId)`, which drops the item
whose command it names and leaves every other item and the terminal barrier as they were. `chat-session-store.ts`
calls it when a replayed send's answer is applied but not durable (`effect !== 'durable'`, the host's `not-applied`):
no run started, so the item is never sent again and nothing waits on it. Before HA4 that answer kept the item and
threw, because `Acknowledge` here requires durable acceptance. This model still holds: `Acknowledge` is unchanged and
takes only a durable answer, and the no-op end is `QueuePlacement`'s `End("noop")` (its `NoDrop` and `NoDuplicate`
invariants), which removes the item without a receipt as a `never` answer does. A Stop pressed for the run the answer
names live (`admitted` or `running`) is sent to that run; otherwise the Stop is released, as when no run started. No
MessageQueue action or verdict changes.
```

```sha256
cd14f1d27a7e4f99c7ef9abb572e713dcf5b971fe08a1c1fbc47e84d2d656f3b  apps/libs/chat-ui/src/db/chat-message-queue-store.ts
4d7ed31f8059a410c1ee7ca275d522b4d0a070813410553eabd5855b26e191e7  apps/ui/app/services/chat-session-store.ts
```
