Branded ids in the project library. A journal row's operation, project and workspace are now the journal's own kinds,
which read every text an earlier build wrote, and chats and route keys are named by their kinds.

Read against LibraryCatalog.tla, the machines' events, states, guards and orders are as they were. These lines read a
value:

- The replay and the discard take the operation of the replay or discard the machine holds. Each state is entered only
  with one, so the empty text that stood for none was never sent.
- A create given an id that is no project id skips the release of an orphaned route, which such text never held, and is
  refused as before.
- A folder's identity record names a project only by a project id. Other text reads as no identity, which the catalog
  already allows for a folder.

The journal's keys, the rows' retries and the settle of a cancelled delete are unchanged. The model is unchanged, and
TLC was not run for this note.

```sha256
0b6ef37a8c4943716f83b032223905d650b85e92a9eafd0e6e3da4b531ebf14f  apps/libs/project-library/src/hooks/project-manager-provider.tsx
5cff120ee69131579a9e156025cd5e2f6aa86bf328b155b6c3ecfbfbc6d31730  apps/libs/project-library/src/machines/library-discovery.machine.ts
bc8c8a2fcb17d89addf8bdf3400064440b6fdb68370ea6dcaf1773a5f988a7f0  apps/libs/project-library/src/machines/library-recovery.machine.ts
af7bf7dad43e93efa96ef777be523fa622f69f2a39f4b9fa9d2d4519088d865e  apps/libs/project-library/src/runtime/project-library-commands.ts
059d9ed67be0519e9fc50600692047598020c0e78c586f2cbdc177ba1433bf01  apps/libs/project-library/src/runtime/project-library-workspace.ts
2f9d09464aa70cf18e3706218d4b496f017639028d024f29a5b9e74407fd55b4  apps/libs/project-library/src/runtime/project-library.ts
```
