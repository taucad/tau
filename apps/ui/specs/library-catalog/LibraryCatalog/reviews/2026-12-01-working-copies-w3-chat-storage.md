Project identity working copies W3 (chat storage scoped by working copy, audit row 24). The library's chat ports and the
project manager's chat methods name the working copy that holds a chat beside its id, and the chat store resolves its
directory through that copy's route (`/projects/<workingCopyId>`); the device-wide `chatId -> projectId` index and
`locate()`'s search of every project are gone. The model's `kept` names durable per-id state, the chat files among it,
and no action reads or writes a chat: `PassStarted`, `PassSettled`, the orphan sweep, the journal and the gate see the
same listing, epoch and writes.

The commands' quiescence lease and a duplicate's source chats read the chats of the row's route, which is its project
id's migrated key until the working-copies store mints its own (W7), so they read the directory they read before; a
committed create writes its chats into the route it mounted. `ProjectLibrary.readChats` waits on the copy's metadata
observation, keyed as before. A chat recency touch updates the library row of the copy, keyed as before. No action,
guard or verdict changes.

```sha256
d02ab2f5fcb8a7fd5216c6dedcdf0d92812df970b445604f33a5716c0398e0f6  apps/libs/project-library/src/hooks/project-manager-provider.tsx
3df846ddd4b20341f7d5444069ec0b5088eefc6197375281f1092d3ebdadc592  apps/libs/project-library/src/runtime/project-library-commands.ts
e92d3f7459236799324ee4464c3e80024f53979a359828b37b3db39b9ef5b8e4  apps/libs/project-library/src/runtime/project-library.ts
```
