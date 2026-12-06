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

The write also skips the steer while the delivery owner is admitting an entry that has no command yet, which is
Steer's `s.owner = None` guard read before the command is persisted. A steer the host refuses because its run already
ended (`RUN_NOT_LIVE`, or `CHAT_RUN_LIVE` naming a successor) holds the entry until the log shows that end, so the
gate then sends it unsteered or holds it behind the successor: the model's Cancel never fires on an ended target, and
the steer is never retargeted. A composer cancel takes back a steered entry whose steer this page never sent and the
log has not applied, under the delivery lock, which is Withdraw before Steer's Cancel. No action, guard or invariant
changes.
```

```sha256
e112d7959b7372420428ae53206a25fe3b8d347dd55041b6bfcab4c81fb7eaf4  apps/libs/chat-ui/src/components/chat-message-queue-view.tsx
3e688790dcda27d5c9fb9cb94db6dc1cc85a5f1d7f3d8b0e5c95600f434cfd79  apps/libs/chat-ui/src/db/chat-message-queue-store.ts
b04d03bc1e7a35b4ed059e627f350e066593b21ed56021103a4d5c5f44501f47  apps/ui/app/chat-clients/use-cad-chat-client.ts
2374cd7daef3526a6866d95a6203dbb49eea71358e505a50ea05ce0233f9fd5d  apps/ui/app/services/chat-session-store.ts
```
