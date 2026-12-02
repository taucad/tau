---
filesystem: minor
---

`FileSystemProvider` gains an optional `observeRecovery(listener)`, returning a disposer: a provider reports there the changes it made itself outside any write call. OPFS reports each replace its recovery completes from a staged copy as a `modified` fact, and the authority ingests it like an observed change, so open editors and the Project Index see the new bytes, also on an engine without `FileSystemObserver`.
