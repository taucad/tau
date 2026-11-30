HA5 and #3057 together: the merged chat-session-store.ts keeps both changes, and neither touches the queue's steps.

```text
HA5 (2026-11-30) after #3057 (created-empty kept until the log first answers): the store now carries both. #3057 keeps
a chat created empty marked so until its log answers and clears the mark on delete; HA5 records a queued item pinned
to another placement (R1), keeps a never refusal's host code in the chat's persisted error, and reads a host wait's
line from `waitLineOf`. Neither changes how an item is prepared, sent, acknowledged or ended, so `Acknowledge`, the
terminal barrier and `QueuePlacement`'s `Retry` and `End` are as the earlier HA5 and created-empty reviews say. No
MessageQueue action or verdict changes.
```

```sha256
3bbec8cc250407c528ca493967fd91bf4caa22813d3a08b61ade11c754bcbc53  apps/ui/app/services/chat-session-store.ts
```
