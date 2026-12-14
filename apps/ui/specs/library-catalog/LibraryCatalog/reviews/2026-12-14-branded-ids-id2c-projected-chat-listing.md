Branded ids ID2c, the listing after a fetch projected chats. `invalidateProjectedChats` moves from the provider into
the library and takes the `ChatId` kind: it rereads the copy's chat listings (`['chats', routeKey]` and `['all-chats']`)
once per projection, then each named chat's own query. A fetch that wrote only chats stored under ids the kind refuses
names no chat id, and a per-id invalidation reread nothing for it, so those rows stayed unlisted until another refresh.
They are now listed on the projection itself (OQ-B5: refused per row, never lost).

Only query-cache invalidation changed. No catalog action, guard or invariant reads it, so the model is unchanged, and
TLC was not run for this note.

```sha256
2e582cf41c28d20847479666fcc2b13e4d9722137f1a59eba0141f70fb306da6  apps/libs/project-library/src/hooks/project-manager-provider.tsx
50aaefb85467e4dac386cbbe077b7dd819ec5142b85df4ff0f97382743164433  apps/libs/project-library/src/runtime/project-library.ts
```
