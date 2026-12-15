---
project-core: minor
---

`@taucad/project-core/chat-history-id` declares how a stored run is named (branded ids ID3): `LeasedRunName` is a `RunId`, or a `LegacyRunId` holding the name an earlier build wrote as written. Before runs took the `run_` prefix (R6) a build minted `req_` and 21 letters or digits, and the wire admitted any 1 to 94 printable ASCII characters, so `legacyRunIdSchema` reads exactly that; `leasedRunIdSchema` and `parseLeasedRunName` read either. New runs are still minted and admitted only as `RunId`s.
