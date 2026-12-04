Project identity working copies W3 (chat storage scoped by working copy, audit rows 22 and 24) changes how
`chat-session-store.ts` reaches a chat's record, not what it queues, delivers or acknowledges.

- The record writes (`patchChat`, `touchChatRecency`, `consumeChatStartupRequest`, `commitCancelledDraftRestore`) come
  from `deps.chatRecordsOf(projectId)`, the writes of the working copy the session was opened under. The same writes,
  with the same arguments, reach the same record: every route key is still its project id's migrated key.
- `getChatHostSettings` reads the chat record and this device's placement through the project route the chat is open or
  observed under, and reads nothing for a chat held neither open nor observed. Every queued command belongs to an
  acquired or observed chat, so the connection `#connectQueuedCommand` selects, the placement `QueuePlacement.tla`
  abstracts as `observed`, reads the record it read before.
- `touchChatRecency` reports a failed recency write instead of rejecting its fire-and-forget callers. Recency is not in
  either model.
- A comment records that `#sessions` and `#observed`, and every lookup by chat id alone such as `removeChat`, are keyed
  by chat id alone until W5.

No action, guard, invariant or verdict of `MessageQueue.tla` or `QueuePlacement.tla` changes, so the models are
unchanged and TLC was not run for this note.

```sha256
e7e1cf6d7f264e9cb21b90616113a441db353d8a54903be27611b4ddc097aff4  apps/ui/app/services/chat-session-store.ts
```
