Ratings move out of the chat store into a per-device record (chat reconnect charter W8, D11). `chat-session-store.ts` loses `rateRun`, `ratingOf`, the page-local `#ratings` map and the host connector's `rated` field, and gains one public `ratings` field: a `ChatRatings` from `#services/chat-rating.js`, which owns the rating record `/.tau/composers/chats/<project>/ratings.json` and its acknowledged delivery to the project's hosts. The store only hands it the Home client and its lock. A rating is not a queued item, a command, an acknowledgement, a barrier, the outbox move or `DropApplied`: its record is its own file, it never reads or writes `queue.json` or the pending-sends record, and it adds no host command or listen, so the queue's actions, guards, invariants and verdicts are unchanged. The model is unchanged and TLC was not run for this note.

```sha256
80fd3e0d61e3915fa3c46b55b8cdaad728d39d07813202ebc69632b5a6e90b8f  apps/ui/app/services/chat-session-store.ts
```
