Project identity working copies W5 (audit row 22). `removeChat` names the working copy deleting the chat, its route's
key, and returns without touching anything when the chat's session, observation or retained projection belongs to
another copy: two copies of one project hold the same chat ids, so a delete in one must not stop the other's queue or
remove its composer record. When the copy matches, which is every call today because both copies share their project
id's migrated key until W7, the queue actor is stopped, its store removed and the composer record removed exactly as
before.

The model's queue, delivery and persistence actions do not include a chat's deletion; the guard only narrows which
deletions reach the session. No action, guard or invariant of MessageQueue.tla changes.

```sha256
8e758ad988f23828bcea75f40ba5f84b6b9e8c1a94b3bc2d693fb30a131d7892  apps/ui/app/services/chat-session-store.ts
```
