`chat-turn-host.tsx` no longer passes a `proseStyle` to `projectSnapshotKernel` when it rebuilds the snapshot's kernel object at admission: the person-facing kernel text is now the only one, so the call takes the preference, owner and profile alone. Only the `guidance` string inside the admitted agent's snapshot is affected, and it is the same text a chat under the former `human` style already received. The admission is built at the same step, from the same turn, with the same key, message and trigger: nothing reaches the queue, a command's identity, an acknowledgement, a barrier, the outbox move or `DropApplied`. No action, guard, invariant or verdict changes, so the model is unchanged and TLC was not run for this note.

```sha256
3df12435a76a6921e9be724bfa383267425aed81486b500dab8bf15ddff73900  apps/ui/app/chat-clients/chat-turn-host.tsx
```
