Branded ids ID2c, chat ids in the library. The library's chat writes that only an open chat makes now take the
`ChatId` kind: recency, the generated name, the startup request's consume, the cancelled-draft restore and the
placement record. `createChat` and `createNavigationRepairChat` return a `CreatedChat`, whose id is a `ChatId`. Reads,
listing, rename, archive, restore, re-key, soft delete, delete and purge keep the stored `string`. A chat stored under an
id the kind refuses therefore stays listed, renamable, archivable and deletable (OQ-B5: refused per row, never lost).

There are two behaviour changes. Each is confined to a chat whose stored id the kind refuses, which no host accepts, so
it can hold no run:

- A create journal's placement is remembered only when the journal's chat id parses.
- The live-project quiescence check before a delete skips such a chat, which no store can observe. Before this change,
  that chat made every delete of a live project fail with "Wait for every chat history to load", however long the
  person waited.

The catalog's actions, guards and invariants are unchanged: quiescence still ranges over every chat that can hold a
run. The model is unchanged, and TLC was not run for this note.

```sha256

```

```sha256
4fe1a7b7c097556692f7544def8f4b70473f9cb4e9c4b19e5d6e5b5a8e4c0180  apps/libs/project-library/src/hooks/project-manager-provider.tsx
a28f5e0dc586bbe046b17e987bb8365f7da403fc2d9e61f00c191dfcdfc1d300  apps/libs/project-library/src/runtime/project-library-commands.ts
ad126df213dc66d2b2f3d5419fed2b47bffc713520ff35a78b1db9e84da2f8cd  apps/libs/project-library/src/runtime/project-library.ts
```
