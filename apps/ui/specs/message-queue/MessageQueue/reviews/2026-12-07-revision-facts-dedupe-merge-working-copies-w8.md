The revision-facts dedupe (taucad/tau#3408, reviewed in `2026-12-07-revision-facts-value-dedupe.md`), merged with main
after taucad/tau#3409. `chat-session-store.ts` now carries both changes at once: `setRevisionFacts` returns early on
facts equal by value to the stored ones, and W8 keys the turn admission, the RPC ledger and the run-elsewhere pull by
each copy's session key (reviewed in `2026-12-06-working-copies-w8-chat-views.md`). The two edits touch different
methods and neither reads the other: the dedupe decides whether a chat actor hears unchanged revision facts, and W8's
keying decides which copy's admission and ledger a session uses. Neither sends a message, starts or cancels a delivery,
or reads or writes anything the queue persists.

No action, guard or invariant of MessageQueue.tla changes, so the model is unchanged and TLC was not run for this note.

```sha256
0803c84f541d67bfe13f1cc7399a8b5a280261f9e54594b7529d42fba36ae859  apps/ui/app/services/chat-session-store.ts
```
