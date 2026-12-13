Branded ids ID1b, with no change in behaviour. The project context's `projectId` field is renamed `routeKey` and typed
`WorkingCopyId`; it held the open copy's route key before this change as well (the `$project` segment, a working
copy's `wc_…` key or a migrated copy's own project id), so turn admission in `use-turn-admission.ts` and the composer
in `chat-textarea.tsx` read the same value under its new name. The origin guard, the Tau Cloud open wait, the host
availability probe, the files-arriving read, the ACP prewarm and the composer's chat records stay keyed per copy, as
before: no queue, turn admission or chat that was keyed by one key is now keyed by another, so two copies of one
project are kept apart exactly as they were. Nothing here is a queued item, a command, an acknowledgement, a barrier,
the outbox move or `DropApplied`, and neither machine is edited, so the alphabet is unchanged. The queue's actions,
guards, invariants and verdicts are unchanged; the model is unchanged and TLC was not run for this note.

```sha256
3de293443080a35bfda5c97148f5cfb81c5a8af7ae3191d57d483d48d64e3788  apps/ui/app/chat-clients/_internal/use-turn-admission.ts
b30ffae9d04820884672619f08c55c123bddb30c048d9e24fb511723583b121e  apps/ui/app/components/chat/chat-textarea.tsx
```
