Branded ids ID2c, page-side chat ids. The page's chat session store, the chat session machine, the message queue
machine and `use-chat` now name a chat by the `ChatId` kind (declared in `@taucad/project-core/chat-id`) instead of
`string`. The store's chat keys, its observed and projected chat ids, `chatRootsOf`, the close plan's live and
stoppable chats, `admitTurn`'s input and the message queue machine's input take a `ChatId`. The queue machine's input
schema parses the chat id with `chatIdSchema` where it was `z.string().min(1)`. A legacy placement is adopted under the
session's own key rather than the stored record's id, which is the same chat.

The change is to types only. A session, an observation and a queue exist only for a chat whose id parses (the page
parses at the URL, the stored editor layout and the worker's projection fan-out). Each send, persistence step, delivery
and stop is therefore computed and delivered as before. The model's actions, guards, invariants and verdicts are
unchanged. The model is unchanged, and TLC was not run for this note.

```sha256
b567e0abc430c81ebf903d681e3e858de0da016f0344df630291d887c6c0a95e  apps/libs/chat-ui/src/machines/chat-message-queue.machine.ts
1dad0f136350389fc9298d4be8c97809b0620514619faaccabb39e2c82d48a96  apps/ui/app/hooks/use-chat.tsx
80acfa56b2c1b9634bbded2b5f1f422644860fd3524db2e451c04f393b665993  apps/ui/app/machines/chat-session.machine.ts
06abaae9a430e73d77ced72b7ac3b3406926e303b3f177508108c05bc5b503e2  apps/ui/app/services/chat-session-store.ts
```
