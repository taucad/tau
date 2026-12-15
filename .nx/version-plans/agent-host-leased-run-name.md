---
agent-host: minor
---

`@taucad/agent-host` names the run of a turn attempt by the `LeasedRunName` kind from `@taucad/project-core` (branded ids ID3): `TurnAttemptKey.runId` and the key of a turn-placement channel request read a `RunId`, or a run an earlier build leased under its `req_` name, so an attempt such a build left held is still reconciled and settled. New runs are still minted and admitted only as `RunId`s. The channel does not read a placement fact's run, and keeps its chat and turn as text, so it delivers every fact and a settlement or placement fact whose run is neither is skipped alone, with a warning, while the listen goes on.
