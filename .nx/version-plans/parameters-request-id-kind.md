---
parameters: minor
---

`@taucad/parameters` settles each request under a `ParameterRequestId`. **Breaking for typed callers:** `ParameterSetRequest.requestId`, every `ParameterSetOutcome.requestId`, and the `confirm` and `cancel` events carry the kind; mint one with `generateParameterRequestId` from `@taucad/project-core/parameter-request-id`, or parse a name you chose with `parameterRequestIdSchema` (any characters, 1 to 256 of them). A request whose id is longer than that is refused as `INVALID_REQUEST`, and a request with no readable id is answered as `unknown`.
