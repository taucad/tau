Review round 2 of the turn reduction's one selector (W6a): the two reads of the log's current run that W6a added (the later stamp of a sidebar Stop, and the row's narrowed host-wait leg) read a run with no lifecycle as `none`, as `selectRunPhase` does, so the type checker no longer sees an unset phase passed where a phase is meant. The ledger makes a run current only at its first lifecycle row, so the value each read takes is unchanged. Nothing here is a queued item, a command, an acknowledgement, a barrier, the outbox move or `DropApplied`, and the session machine is not edited, so the alphabet is unchanged. The queue's actions, guards, invariants and verdicts are unchanged; the model is unchanged and TLC was not run for this note.

```sha256
eaf5bb75135e2fed3c59bdbf10e7535eabe324eb53bd38fbebef412343ddb002  apps/ui/app/services/chat-session-store.ts
```
