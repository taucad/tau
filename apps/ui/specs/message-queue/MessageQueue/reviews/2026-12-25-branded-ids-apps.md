Branded ids in the applications and the chat library. The queue's store, machine and view, the chat session store, its machine, the outbox gate, the turn admission and the chat
client now type the ids they pass: a session's project is its route key (`WorkingCopyId`), a turn's run and a stop's
target are stored run ids, an approval is an `InterruptId`, and the entry being sent or moved is a `MessageId`.

Read against MessageQueue.tla, almost every line differs in its type alone. These read a value:

- The store binds a live project session only under a key that is a route key. The sessions store mints or parses every
  key it publishes, so no session is skipped.
- `pinnedElsewhereOf` names no computer when the stored placement holds none this build can read. The entry stays pinned.
- A stored queue record's entry ids are read as message ids and its run ids as stored run ids. Both take any text an
  earlier build wrote there, so no record is refused that was read before.
- The departing send of a chat with no session is named by its queue entry's id, which is its message's id.
- The model attempt lookup waits when it is asked about no attempt. Nothing asks while none is pending.
- Turn admission skips the credit estimate for a stored model that names no route. No estimate was published for one
  before either, so the turn went on in silence, as it does now.

No send, claim, settle, withdraw or retry changed its guard, order or write: the outbox record's fields and the gate's
branches are as they were. The model is unchanged, and TLC was not run for this note.

```sha256
795bff3a3f329d90539e84d30a9364a51a07337c023c16a0afb1ec96d36f45be  apps/libs/chat-ui/src/components/chat-message-queue-view.tsx
39ae3abfde57f6bd4ea1680c6569c5ddefa137e397d474e3e3285cf7290eb275  apps/libs/chat-ui/src/db/chat-message-queue-store.ts
4a7175f91593c8caf867010576eb0168f9a1289e49504c0ff405a81d4092e6d7  apps/libs/chat-ui/src/machines/chat-message-queue.machine.ts
e5d6479ed26d782402db0be6446b8da89ef1516aad75d24de462bdbc537ce40d  apps/ui/app/chat-clients/_internal/use-turn-admission.ts
9ed6054ca88b6f2d14481ccab4321d420a84f3d67613f4b27f15bfef5fe982db  apps/ui/app/chat-clients/use-cad-chat-client.ts
06ed69de603571c8c53274fe177e64ed222f74ab37c6e5bd3f0b0c4b2ede98be  apps/ui/app/components/chat/chat-textarea.tsx
f8e5b9ef2e9661f8171617821969df1ba2c7568af830e63ecdab9f591aba7cfb  apps/ui/app/hooks/use-chat.tsx
63b1bce957ee15142c6fd9ba0dd29cf4bd6530e4e91398cd6f1cbf3be253614d  apps/ui/app/machines/chat-session.machine.ts
118488d5877ba48926c6678095d23c2caf627259fd5138e5dcf884c14f646e01  apps/ui/app/services/chat-session-store.ts
c5bcee7102750aac95df38ec55726bcdd2386eafdea6f5f186f33afc8ba4341d  apps/ui/app/services/outbox-gate.ts
```
