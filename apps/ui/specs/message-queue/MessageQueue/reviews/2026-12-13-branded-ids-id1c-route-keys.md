Branded ids ID1c, with no change in behaviour. `use-turn-admission.ts` types the Tau Cloud open wait's key as the route
key it already was (`awaitCloudOpenWritten(routeKey: WorkingCopyId, …)`), `chat-textarea.tsx` types the files-arriving
read's key the same way, and `chat-session-store.ts` passes its key to `writeChatPlacement` under the parameter's new
name, `routeKey`; the placement record is written to the same path, keyed by the same copy, with the same fields. No
queue, turn admission, chat or placement keyed by one key is now keyed by another, nothing here is a queued item, a
command, an acknowledgement, a barrier, the outbox move or `DropApplied`, and neither machine is edited, so the alphabet
is unchanged. The queue's actions, guards, invariants and verdicts are unchanged; the model is unchanged and TLC was not
run for this note.

```sha256
877f274f0b855a81d1df2c82dfede9e0e8a1366630cc43aad777cc3a78097ec5  apps/ui/app/chat-clients/_internal/use-turn-admission.ts
90779d85068cc2cdd03ce4c048620edbd5e6b1ff531df5a3f4f67438421ca225  apps/ui/app/components/chat/chat-textarea.tsx
5d6d5eccb289a16003da7802b253b5d5d18a06967db018eeb02928c44e64f280  apps/ui/app/services/chat-session-store.ts
```
