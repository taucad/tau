A send can be written already steering (Queue follow-ups off, or the send-now chord). The model is unchanged.

```text
use-cad-chat-client.ts captures `steerRunId` with the send's intent, at submit, only for a caught-up live run.
chat-session-store.ts then writes the entry, in the locked update that queues it, with the same steer record
`steerQueuedMessage` writes (`cancel`, `supersede: true`, that run), now built by one helper (`withSteer`), and only
when no other entry carries a prepared command or a steer. Otherwise it queues as an ordinary send.
chat-message-queue-store.ts only widens the intent type; chat-message-queue-view.tsx only moves Send now's
explanation from a `title` to a Tooltip.

In MessageQueue.tla this is Submit(t, m) followed by Steer(t, m) with the queue lock held across both: Steer's guards
(`s.owner = None`, `s.prepared = None`, `s.steerItem = None`) are the ones the write checks, and `target` is a run the
tab observed. Capturing the run at submit rather than at the write can only make the target older than the tab's
latest observation; with TargetedCancel, Cancel then waits for `observed[t].run = s.target`, and a target that has
ended is never cancelled, so WrongCancellation and SteerWaitsForTerminal hold as before. No action, guard or
invariant changes.
```

```sha256
e112d7959b7372420428ae53206a25fe3b8d347dd55041b6bfcab4c81fb7eaf4  apps/libs/chat-ui/src/components/chat-message-queue-view.tsx
2c229e28c6a2b8c54f44ca963bab0a23ffcef7373edb375004cf392d615ab8d4  apps/libs/chat-ui/src/db/chat-message-queue-store.ts
b04d03bc1e7a35b4ed059e627f350e066593b21ed56021103a4d5c5f44501f47  apps/ui/app/chat-clients/use-cad-chat-client.ts
66382c7977933930c94f3f7dde329423ec35da90b82ca10cb1e0e08bc24336ad  apps/ui/app/services/chat-session-store.ts
```
