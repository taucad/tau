---
filesystem: minor
revisions: minor
---

Discovery never lists one project directory twice, and a stock clone keeps its project's id (project identity working copies W6).

In `@taucad/filesystem`:

- A pass compares each available root with the roots before it, by `isSameEntry` for a picked web folder and by real path on a disk host. Of roots that are one folder it reads the first that holds a registered project route, else the first in the list, and reports each other one `inaccessible` with the reason `alias` and `aliasOf`, the key of the root read, so its projects count as unavailable, never as gone. Copies of one id on a disk host, and links to directories that carry no id, are compared by real path, and a directory reached through a link is listed once, under its own name. The guard costs one comparison per pair of roots and one real-path read per copy, never a read per project.
- A copy delete waives the Trash only on a different directory: a location read holding the id that is the target reached by another name (a link to it, or a root that is one folder with its own) is not counted, and one that cannot be told apart answers unknown, so the delete is refused. `probeProjectDirectories` leaves such a location out of what it answers for `except`, and no location under an alias root is probed.
- `FileSystemProvider.realPath`, optional, answers a path's host real path with links followed. `NodeFsProvider` and `NodeFsProviderClient` declare it, and a link that leaves the root is refused as every read refuses it. The Node fs wire protocol is now version 14, which adds `realPath`.
- `WorkspaceFileService` takes `repositoryProjectId(remoteUrl)`. Given it, a project directory with a declaration and no identity record takes the id its repository's own remote names, whatever the remote is called, instead of a fresh one, and the identity sweep counts such a directory by that id, as it does one whose declaration does not parse. Only `[remote "<name>"]` `url` keys of `.git/config` are read. A config that cannot be read leaves the directory unidentified and writes nothing, and the next pass reads it again. Two remotes naming different ids restore neither.

In `@taucad/revisions`: `tauRemoteProjectId(apiBaseUrl, remoteUrl)` answers the project id a remote URL names when it is exactly this API's `/v1/git/<projectId>.git`, and `undefined` for any other URL. `tauCatalogueUrl` is built on it and answers as before.
