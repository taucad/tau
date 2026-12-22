---
project-core: minor
revisions: patch
---

`@taucad/project-core` names the ids a stored chat record carries. A record is written back whole on every save, so an id its kind refuses is kept as the text an earlier build wrote, under a legacy kind that equals no current id:

- `@taucad/project-core/stored-chat-id`: `ChatName` is a `ChatId` or a `LegacyChatName`, with `chatNameSchema`, `parseChatName`, `chatIdOfName` and `chatIdsOfNames`. `@taucad/revisions` declared it before and still exports `ChatName` and `parseChatName`.
- `@taucad/project-core/stored-project-id`: `StoredProjectId` is a `ProjectId` or a `LegacyProjectId`, with `storedProjectIdSchema`.
- `@taucad/project-core/checkout-id` adds `StoredCheckoutId`, a `CheckoutId` or a `LegacyCheckoutId`, with `storedCheckoutIdSchema`.

No stored id changes, and every one that read before still reads.
