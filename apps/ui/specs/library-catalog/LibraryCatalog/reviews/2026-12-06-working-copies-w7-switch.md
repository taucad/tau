Project identity working copies W7. Every working copy now has its own device key: a create mints one, a directory
found by discovery is registered under a recovered or minted key in the same transaction as its library state, and a
byte copy of a directory another row names is held until the person chooses. `runtime/project-library.ts` drops a
kept row that the pass did not see only on a probe of that row's own place, read by the authority under the project's
lock: a held or unknown answer keeps the row, and only a vacant one drops it. `project-library-commands.ts` journals
the minted key with the create, passes it to the commit as the route, sets the stub's Tau Cloud intent on it, and lets
a delete release only its own copy's state, its cloud intent included. Two copies of one project are two rows and
never a conflict, so the conflict and route-blocked answers are gone from route access. `project-library-workspace.ts`
binds a folder by registering its row instead of writing `configs[projectId]`, and "Use this folder" is removed. The
provider and `library-access.machine.ts` only follow the row key through their reads.

The model's project is one row: its `Absent` for a row reads storage at that row's place under the lock, which is
`AbsenceProof = "storage"`, and the orphan sweep in `PassSettled` keeps a row whose place the probe cannot read, which
is `~Absent` when the workspace is away. Registration happens inside the pass's writes, which a write stop already
skips. The conflict and route-blocked answers were abstracted away, so removing them changes no action. No action,
guard, invariant or verdict of LibraryCatalog.tla changes.

```sha256
0ca30a623718e12fa5bdf12e2337e59178dd53c939d28a4156f49e80c48d6f27  apps/libs/project-library/src/hooks/project-manager-provider.tsx
b519765dc606aa581aad9fd660ae88ee4b5b693ba68d4b7b68e317e431d7496f  apps/libs/project-library/src/machines/library-access.machine.ts
b5d8ec151eebaf755ddfcd56376f23560b1b8f5fb1e5acfb26ca596204076ae2  apps/libs/project-library/src/runtime/project-library-commands.ts
af3a2ee4c7c5bc62d142a6563a43a15c5dd88a58722af2b735c0ca32c50266bb  apps/libs/project-library/src/runtime/project-library-workspace.ts
82b2ed82f042a1cef5f8aa601f4255c82e4250539a3e6a0c15d7acca606e2661  apps/libs/project-library/src/runtime/project-library.ts
```
