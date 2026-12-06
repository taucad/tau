Project identity working copies W5 (audit row 22). The chat session store keys its sessions, observations,
projections and per-chat reads by working copy and chat (`ChatKey`, the route key a chat is acquired or observed under),
so two copies of one project hold separate sessions, queue actors and composer bindings for one chat id. `acquire` and
`observe` no longer refuse a second copy of a chat id; a call that names only the chat addresses the copy that holds
it, or the copy whose session was added last. `removeChat` names the deleting copy and stops only that copy's queue
actor, store and composer record; another copy's session of the same chat id is untouched. Every call today names the
same copy, because both copies share their project id's migrated key until W7, so each queue behaves exactly as before.

The model describes one chat's queue, delivery and persistence; which map entry holds that chat's session is not one
of its actions, and each copy's session runs the same actions on its own queue. No action, guard or invariant of
MessageQueue.tla changes.

```sha256
5ebbecc57a64bff76976c52c49203ab05f037b4981feeec09b7842267cd241d5  apps/ui/app/services/chat-session-store.ts
```
