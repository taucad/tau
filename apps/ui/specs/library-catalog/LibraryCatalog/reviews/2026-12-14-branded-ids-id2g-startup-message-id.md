Branded ids ID2g, the message id of a new chat's startup request. `runtime/project-library-commands.ts`: the services'
`buildUserMessage` returns the composed message with its id typed as a `MessageId` (from
`@taucad/project-core/chat-history-id`), so the startup request a new project's chat is seeded with names its message by
that kind. The page's builder mints the id with `generateMessageId`, which gives the same `msg_` id it minted before.
The id's text, the request's other fields and the record the chat is written with are unchanged.

LibraryCatalog.tla does not model a chat's startup request or its message. The journal, locks, mutation phases and the
access, discovery and recovery machines are unchanged, and no action, guard, invariant or verdict of the model changes.
The model is unchanged, and TLC was not run for this note.

```sha256
0f4e9e15cfae75fbffc122c7aaa25ca8fc7f84c70c8cda9ab5fd5bd23574b79c  apps/libs/project-library/src/runtime/project-library-commands.ts
```
