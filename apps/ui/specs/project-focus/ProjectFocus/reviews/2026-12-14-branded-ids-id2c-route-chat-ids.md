Branded ids ID2c, the route's chat id. The committed route's chat, the route intent's created chat, the project route's
`requestedChatId`, `createdChatId` and `onFocusedChatResolved`, and the live sessions' segment refresh now take the
`ChatId` kind instead of `string`. The URL's `?chat=` is parsed where it is read (`projectChatIdFromSearch`): a value the
kind refuses reads as no chat selected, as an absent parameter already did. A foreign segment path names its chat as
the writing device stored it, and it is refreshed only when that id parses and the chat is observed. An id that does not
parse names no observed chat.

Focus, the route requests, the joins and the chat requests are sent and answered as before, for every chat a person
can open. The model's actions, guards, invariants and verdicts are unchanged. The model is unchanged, and TLC was not
run for this note.

```sha256
9b629ab8fa9f0c8900c56e8322c099e69083a675f0c4271f3ad16dba3b03f0d6  apps/ui/app/machines/focus.route-state.ts
8986f1396adf1c2ed7ee96ef90cd0ef67f9b485cba99bcd48360f6a5027f4c8b  apps/ui/app/routes/w.$workspace.$project/project-live-sessions.tsx
5faf85a839820593a3fa4f82fd942b4b21eaa377a287b518abddd2da0577f311  apps/ui/app/routes/w.$workspace.$project/project-route-intent.tsx
6dd0458fd8328ebb6f18cae44255d5bbc0140b68d9f4d0806fd050bd5ca9c418  apps/ui/app/routes/w.$workspace.$project/project-route.tsx
```
