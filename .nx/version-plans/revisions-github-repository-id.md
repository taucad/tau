---
revisions: minor
---

`@taucad/revisions` names a remote's GitHub repository by the `GithubRepositoryId` kind (branded ids ID9d): `Remote.repositoryId`, `SetRevisionRemoteInput.repositoryId`, the remote machine's `connect` event, context and facet, and `remoteOf`'s metadata. `githubRepositoryIdSchema` and `readGithubRepositoryId` are exported beside it: 1 to 64 decimal digits, what both legs have always read back from `remote.<name>.tauRepositoryId` and what every build has written there (the decimal text of GitHub's positive integer id). Any other recorded value still reads as no repository id; a value of more than 64 digits, which no build wrote, now does too. `setRemote` still refuses a GitHub remote without a decimal id.
