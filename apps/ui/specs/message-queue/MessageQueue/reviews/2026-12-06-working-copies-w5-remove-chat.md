Project identity working copies W5 (audit row 22). The chat session store keys its sessions, observations, projections
and per-chat reads by working copy and chat (`ChatKey`, the route key a chat is acquired or observed under), so two
copies of one project hold separate sessions, queue actors and composer bindings for one chat id. `acquire` and
`observe` no longer refuse a second copy of a chat id; a call that names only the chat addresses the copy that holds it,
or, while two copies hold it, the copy whose session, else observation, else projection was added last. `removeChat`
names the deleting copy and stops only that copy's queue actor, store and composer record; another copy's session of the
same chat id is untouched. Every call today names the same copy, because both copies share their project id's migrated
key until W7, so each queue behaves exactly as before.

A host command's answer wakes the own source of the copy it was sent for, a chat noted created empty settles empty only
in the copy that created it, and focus names a copy; `noteCreatedEmpty`, `focusChat` and `blurChat` take the route key
before the chat id, as `removeChat` does. Disposing one copy's session clears the chat id's turn admission and RPC
ledger only when no other copy holds a session of that chat, and its listeners only when no copy holds or observes it,
so releasing one copy never stops another copy's queue from being admitted or heard.

The model describes one chat's queue, delivery and persistence; which map entry holds that chat's session is not one of
its actions, and each copy's session runs the same actions on its own queue. No action, guard or invariant of
MessageQueue.tla changes.

```sha256
bb20fb341c604f2c4994a9b21c3164ad25208d1224537597f313e443cdcc384f  apps/ui/app/services/chat-session-store.ts
```
