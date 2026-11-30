Merged review of `chat-session-store.ts` after #2927 (HA4: a refused claim retried to the still-closing bound, applied
queue items ended) landed alongside the phone-open session fix (the created-empty fact kept until the log answers and
cleared on delete). The two changes touch separate paths: HA4 changes claim retry and queue-item ending, while the
created-empty fact only chooses a session's initial `empty` or `loading` transcript. Both reviews still hold for the merged
text. No action or verdict changes.

```sha256
e5534b10f87a7b8db83bc0416ed0a55e615f444b955bc4e3a1f8f7eda8d5c313  apps/ui/app/services/chat-session-store.ts
```
