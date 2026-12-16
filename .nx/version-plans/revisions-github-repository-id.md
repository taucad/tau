---
revisions: minor
---

`@taucad/revisions` names a remote's GitHub repository by the `GithubRepositoryId` kind (branded ids ID9d): `Remote.repositoryId`, `SetRevisionRemoteInput.repositoryId`, the remote machine's `connect` event, context and facet, and `remoteOf`'s metadata. `githubRepositoryIdSchema` is exported beside it: 1 to 64 decimal digits, exactly what both legs have always read back from `remote.<name>.tauRepositoryId` (any other recorded value still reads as no repository id) and what every build has written there (the decimal text of GitHub's positive integer id). `setRemote` still refuses a GitHub remote without a decimal id.
