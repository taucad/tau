---
host: minor
---

A held copy can be released, separated and reconnected through the host (project identity working copies W9). The revisions status channel says `held: true` while the copy's first open found it held, and the revisions request channel takes `keepInSync`, `separateCopy` (with the `projectId` the copy becomes) and `reconnectCheckouts`. `separateCopy` validates `projectId` as a project id and answers `{ projectId }`, the project the copy becomes (an earlier separation's when one is under way). The status also says `held: true` once a cloud call is refused because another client held the copy since, and carries `unavailableCheckouts` while linked-checkout records stay unavailable.

A directory with no identity record takes the project id its own remotes name (project identity OQ11): a remote, of any name, whose address is a Tau Cloud repository (`/v1/git/<projectId>.git`) gives the id when exactly one project is named. A linked worktree's `.git` pointer file is followed (`gitdir:`, then `commondir`) to the shared config that holds its remotes. A stock clone that `tau serve`, the CLI or a local machine store opens is therefore the project it was cloned from, and its cloud remote is its own.
