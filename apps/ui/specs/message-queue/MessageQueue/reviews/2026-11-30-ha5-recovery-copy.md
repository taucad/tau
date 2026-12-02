HA5: a refused or pinned queued send keeps its code and its item; only the words and the card change.

```text
HA5 (2026-11-30, host-attachment reliability HA-I4, I1): three seams change their copy and what they record, not the
queue's steps. `chat-session-store.ts`: a queued item prepared for another placement than the one this page reaches
still throws before any send, as before, and now records it as pinned elsewhere (R1), cleared once the outbox no longer
holds that item at that placement; the person's Remove or Send here instead withdraws it and queues the same message
under a new command id, so no host replays the first id. A `never` refusal still ends the item and now keeps the
host's code in the chat's persisted error, stamped with where the log stood (`commandRefusalOf`); a host wait's line
reads from `waitLineOf` instead of a local set, with the same codes. `chat-message-queue.tsx` hides the strip's error
while R1 holds the pinned entry. `use-turn-admission.ts` rewords the pending-placement refusal. This model still holds:
`Acknowledge` and the terminal barrier are unchanged, and the pinned wait is `QueuePlacement`'s `Retry` with the
person's withdraw. No MessageQueue action or verdict changes.
```

```sha256
a486ab0f07ff06df2862bc03843ed6b036afccde3a248c77621740d88d924569  apps/ui/app/chat-clients/_internal/use-turn-admission.ts
b1d14024fe497cf7cab0a6c210e41bae3078be9a6b91064677639432940ed4e3  apps/ui/app/components/chat/chat-message-queue.tsx
e0d8d7f189ecb4079cc6ad10727181059d889b4aa3da8db9aef720856c7bb42e  apps/ui/app/services/chat-session-store.ts
```
