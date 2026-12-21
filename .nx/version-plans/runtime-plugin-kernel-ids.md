---
runtime: minor
---

Kernel IDs follow the installed plugins: `client.describe`, a document's `described` event, `snapshotSource` and `bestRouteFor`'s `kernelId` option now take their type from the runtime's kernel plugins, as routes and render options already did. A client whose runtime is not known keeps `string`. Removes the types `KernelProvider`, `KnownKernelProvider`, `KernelProviderId` and `BackendProvider`, which listed Tau's own product catalogue: use `CollectKernelIds` for a runtime's kernels.
