---
host: minor
---

The ids a host passes to its peers are typed by their kinds. `HostReleaseId` with `hostReleaseIdSchema` (new, exported) names one release or shutdown a composition asks a project host for. A daemon’s `session` event carries a `HostSessionId`, a stored credential a `PairedDeviceId` and a `UserId`, a job attempt host the `JobId`, `JobAttemptId` and `JobRunnerId` of `@taucad/jobs`, and `HostMcpEndpoint.mint` and `activate` take the agent host’s `StoredRunId`. A pairing whose stored account id is not a user id keeps its device, its credential and that text, a `Stored<UserId>`, and its runs name no account. `TurnCheckout.baseRevisionId` is absent, no longer empty, on a branch with no revision yet, and `openProjectRevisions` takes its `projectId` as a `ProjectId`.

Options and results you pass or read are typed the same way: `HostWorkspace.projectId` and the project `HostDaemonOptions.observeChats` names are a `ProjectId` (`@taucad/project-core/project-id`); the revision `ProjectRevisionVerbs.tag` takes is a `RevisionId` (`@taucad/project-core/revision-id`); `RevisionPublishOutcome.publicationId` is a `PublicationId` (`@taucad/project-core/publication-id`); and the runs that `ProjectHostOptions.shell` resolves to a chat, that key `ShellCheckouts`, and that `AcpExternalAgentPortOptions.mcp` mints and activates for are a `StoredRunId` (`@taucad/agent-host/wire`). Parse text with the schema of the same name first.

No message between a host, the API, a page or an external agent changed.
