Project identity working copies W5 (device state keyed by working copy, audit rows 13 to 17, 19 and 22). The library's
device stores take the working copy's key: `touchProject`, `getEditorState`, trash, restore, disclosure, consent and the
library-state row are addressed by `WorkingCopyId`, and the library-state row now carries its copy's project id and
locator (OQ21), written for a recovered row and for a row whose copy moved. Commands still take a project id and derive
the row's key with `routeKeysOf`, the migrated key of that id until W7 mints keys, so every store is read and written
under the key it was before. A create journals the created route's key beside the project id, a duplicate its source and
target keys, and the default backup intent is set under the row's key with its project id. A permanent delete removes the
deleted copy's device state by its route's key, which is the project id for every journaled row today. A first chat
created empty is noted to the chat store with the created project's key, the copy its sessions open under.

The model's `kept` names durable per-id state; none of these writes is an action it orders. `PassStarted`,
`PassSettled`, the orphan sweep, the journal and the gate see the same listing, epoch and writes. The locator update is
a device row written while the listing is built, from the pass's own locators; a failed write is logged and left to the
next pass, never fails the listing, and is never an input to a verdict. No action, guard or verdict changes.

```sha256
6f8f8405d9f652e674a47b6003b56c6cdc6793b4550d638337aa905a66bba71f  apps/libs/project-library/src/hooks/project-manager-provider.tsx
1eba4230e36a578537e1982d2d8ca30fb3fa3157dd7d66ecdc33193e38c2efff  apps/libs/project-library/src/runtime/project-library-commands.ts
e67bd2266d7273f46c40a501950a03791fd4343bfaad8abaf9e71913e81fe8dc  apps/libs/project-library/src/runtime/project-library.ts
```
