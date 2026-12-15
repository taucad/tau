Branded ids ID3, chat and turn id kinds through revisions. The store's two private watches of a chat's files,
`#watchChatRecord` and `#watchOwnFiles`, now take the chat's id as a `ChatId` where they took a `string`. Every caller
already passed a `ChatKey`'s `chatId`, which is a `ChatId`, so no value is parsed, refused or set aside at either
seam, and the watched paths are built from the same id by the same `chatRecordsPath` as before.

Only a parameter type narrowed. What a send persists, when it is delivered, held or released, the queue's order, and
which watch events wake the source are all unchanged; nothing in the model refers to the id's type. The model's
actions, guards, invariants and verdicts are unchanged and neither machine's states or events changed. The model is
unchanged, and TLC was not run for this note.

```sha256
6bc735b4e8574a5458367cc4fe757ec5685c1739b31b51199ecb475cada01ba8  apps/ui/app/services/chat-session-store.ts
```
