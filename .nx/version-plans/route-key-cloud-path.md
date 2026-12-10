---
project-core: minor
revisions: minor
host: minor
---

Tau Cloud is addressed by the cloud project, never by a working copy's route key.

- New subpath `@taucad/project-core/cloud-path` (first-party): `cloudProjectUrl`, `cloudGitUrl` and `cloudGitRemoteUrl` build Tau Cloud's per-project URLs from an API base and a `ProjectId`, and `isCloudGitRemoteOf` says whether a remote URL is a project's Tau Cloud repository, whatever its origin.

Breaking:

- `tauRemoteUrl`, `registerProjectOverHttp` and `readRemoteStorageOverHttp` in `@taucad/revisions` take a `ProjectId` (parse with `projectIdSchema`); a plain string, or a working copy's `wc_…` key, no longer type-checks. `tauRemoteUrl` no longer throws for an unsafe id, because a parsed project id cannot leave the path.
- `tauRemoteProjectId` answers `ProjectId | undefined`: a URL whose last segment is not a project id names no project.

`@taucad/host` parses the project id it names to Tau Cloud before it builds a remote, registers a project or reads its storage.
