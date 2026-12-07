---
filesystem: minor
project-core: minor
---

A project route's id may be a working copy's own minted key, and writes and commits through it still hold the project's lock (project identity working copies W7).

In `@taucad/filesystem`:

- `CommitPendingProjectDirectoryInput.routeId`, optional, names the route a committed pending directory mounts at: a working copy's key, validated as a pair with `projectId` (a minted `wc_` key, or the project id's own migrated key). Absent, the directory mounts at the project id's migrated key, as before, so a journal written by an earlier build still commits.
- `MountMetadata.projectId` and `MountEntry.projectId`, optional, carry a project route's project id, which a minted route id does not spell. A write through such a route holds `project:<routeId>` and `project:<projectId>`, so `verifyAbsent` and the deletes' proofs, which hold the project's lock, still exclude a write through any working copy of the id. A route whose id is the project id holds one lock, as before.
- An identity write invalidates and announces its path under every project route staged on its directory, not only under the route the project id spells; a directory no route binds names its migrated route, as before.
- `@taucad/filesystem/git-config-remotes` exports `remoteUrlsOf`, which returns every `[remote "<name>"]` URL a `.git/config` names, reading section and key names case-insensitively, unquoting values and dropping trailing comments, as git does. Discovery's own remote identity check already used it.

In `@taucad/project-core`:

- `@taucad/project-core/project-id` mints ids: `generateProjectId` returns a fresh `ProjectId` and `generateWorkingCopyId` a fresh `WorkingCopyId`, each parsed by its kind's schema. The package now depends on `nanoid` at runtime and keeps it external, so the published build ships no copy of it.
