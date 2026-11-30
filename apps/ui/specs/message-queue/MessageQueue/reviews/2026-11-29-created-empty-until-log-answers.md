A chat created empty stays settled `empty` until its log answers.

`ChatSessionStore` kept the created-empty fact (`noteCreatedEmpty`) only until the chat's first session was created,
so a session disposed and created again before the log answered, as a phone open's hidden boundary did, started
`loading`. The fact now lasts until the chat's log answers (a settled transcript, or a refused read) or the chat is
deleted. It sets only the transcript's initial load state: no queue action, admission, delivery or persistence step
reads it, and no action or verdict changes.

```sha256
75f01ea70dfdbfc836412bb4fd009f1af66c7fcde876d5188ef38594d0d42569  apps/ui/app/services/chat-session-store.ts
```
