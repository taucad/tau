Branded ids ID2: runs and agent host commands have their own kinds (`run_`, `cmd_`), so a queued send's request id is
now a run id and its start command's key is `startCommandIdOf(requestId)`, where it used to be the request id itself.
The map is one to one, so each item still has exactly one start key, a replay re-sends the same key, and the log's
`applied` ledger answers for the same item: the store's invariant now reads `command.commandId ===
startCommandIdOf(requestId)`, the acknowledgement and `end` match the item's own command as before, and the advance's
STO-25 E2d check, which ends an unprepared send the log already applied, looks up the start key its run names (this
change found it still looking up the bare request id, which would have sent a second turn once the two ids differed).
`chat-turn-host.tsx` mints a start's run when the gesture has none and keys the start by it; a resume and a Steer mint
a command id of their own, as before. The seed's run is derived from its startup request id, so a reload re-sends the
same start key.

Ruling OQ-B5 refuses ids written before the split, with no migration: a saved queue that holds a `req_` request or
command id fails its read with the store's existing unreadable-file error ("Queued messages could not be read. The
saved file has been preserved."), the same path as any file the schema refuses. No item is dropped or delivered from
it, so no send is lost or sent twice. A Stop, Steer, resolve or resume aimed at a run the log recorded under an old
id is not sent: Stop lets go as it does over a run that has already ended, Send now's Steer is refused before the
queue is written, and the sidebar's cancel, steer, resolve and resume answer that there is nothing to command. These are outside the model, which takes storage as well formed (README, storage corruption)
and does not model a command the page declines to send.

The queue's actions, guards, invariants and verdicts are unchanged and neither machine's states or events changed;
the model is unchanged and TLC was not run for this note.

```sha256
53252e83ff0010cffb95550f9db38949492e9530503a50b5a845540aca131488  apps/libs/chat-ui/src/db/chat-message-queue-store.ts
20b77d15b15aa86febf053bd21728d1f5dd034b4831d1e0c543face41d333e30  apps/ui/app/chat-clients/chat-turn-host.tsx
4c7f2eaa8bd6ad9b9065ab8edb9b4167523f402141eb7e9e6b8d6c44f58204bd  apps/ui/app/machines/chat-session.machine.ts
2d8aea5464b5791913d1117ab353688b0bf2b7b591b0942168da6db5b69e6fde  apps/ui/app/services/chat-session-store.ts
```
