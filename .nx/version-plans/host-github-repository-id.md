---
host: minor
---

`@taucad/host` parses a `connectRemote` revisions request's `repositoryId` as a `GithubRepositoryId` (branded ids ID9d). A value that is not one is left out, so a GitHub connect without a decimal repository id is refused by the remote as before, and any other connect records nothing for it, as before.
