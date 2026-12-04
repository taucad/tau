---
filesystem: minor
---

A node root whose host goes away is taken out of service instead of failing every read until reload. When the node filesystem channel closes (a desktop services utility crashes, or the `tau serve` daemon that served the page stops), `ProviderRegistry` tells its new `setRootsLostListener` listener which node roots it disposed, and `WorkspaceFileService` unmounts their routes and publishes them `unreachable` with the new `rootHostGoneCode` (`ROOT_HOST_GONE`). `recheckRoots` admits them again from the next host, as it does any unreachable root.
