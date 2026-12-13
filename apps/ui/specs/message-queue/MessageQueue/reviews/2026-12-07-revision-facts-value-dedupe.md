Revision facts are relayed only when they change (taucad/tau#3408). In `chat-session-store.ts`,
`setRevisionFacts` now returns early when the facts it is given equal the stored ones by value, so each chat actor
no longer receives an unchanged `dirtyChanged`, `syncState` or `turnFinalized`. The stored facts are still replaced
whenever they differ, and a chat root that starts later still receives them through `#startChatRoot`.

The model describes one chat's queue, delivery and persistence; revision facts are not among its variables or actions.
A dropped event repeats facts the chat already holds, so it can release, block or reorder no send, and no persisted
queue state is read or written on this path. No action, guard or invariant of MessageQueue.tla changes.

```sha256
55d654b137b26a401d0ed19702569dc5334dae09d9fb7834618477287e2e7f77  apps/ui/app/services/chat-session-store.ts
```
