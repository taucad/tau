---
host: minor
---

The ids a host passes to its peers are typed by their kinds. `HostReleaseId` with `hostReleaseIdSchema` (new, exported) names one release or shutdown a composition asks a project host for. A daemon’s `session` event carries a `HostSessionId`, a stored credential a `PairedDeviceId` and a `UserId`, a job attempt host the `JobId`, `JobAttemptId` and `JobRunnerId` of `@taucad/jobs`, and `HostMcpEndpoint.mint` and `activate` take the agent host’s `StoredRunId`. A pairing whose stored account id is not a user id keeps its device and credential and reads without the account. `TurnCheckout.baseRevisionId` is absent, no longer empty, on a branch with no revision yet, and `openProjectRevisions` takes its `projectId` as a `ProjectId`. No message between a host, the API, a page or an external agent changed.
