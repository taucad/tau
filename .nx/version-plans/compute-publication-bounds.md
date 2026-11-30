---
runtime: minor
---

A render followed by its exports now stores every result it computed, on every transport, so a second host reuses all of them instead of rebuilding.

- `@taucad/runtime`: deferred cache publications are grouped by edit, a key derived from the build's source, kernel and parameters with defaults resolved; the lane, view options, export format and middleware list are left out, so a preview build, its mesh, the exact replay and its exports share one edit even across documents. The newest two edits are kept, and an edit that holds only transient frames goes first. Within an edit at most five results are held: exports drop first, then meshes, and a build is never dropped by the count. Every held value together stays under 64 MiB, dropping held frames, then unkeyed results, exports, meshes and builds, with reason `held-bytes`. Results with no edit (parameter descriptions, jobs) keep the bound of four and its order. `RenderIdentity` carries the optional `editKey`.
- `@taucad/runtime`: a kernel may report `nativeHandleBytes` with an evaluation: its estimate of the handle snapshot's size. Only the publication guard reads it, to charge a queued build for the handle it keeps alive; a kernel that reports none is charged 0, as before.
- `@taucad/runtime`: `nodeWorkerTransport` and `webWorkerTransport` let the worker drain its delivered publications and clean up before they terminate the thread, as the in-process and Electron transports already did. Before, a client that closed right after a render lost every result still waiting to publish.
- `@taucad/runtime`: each `kernel.compute.publication` span reports the edit and kind it was queued under, its estimated held bytes, its encoded size and encode time, and the queue's length and held bytes when it settled. A result queued after a nested build on the same operation reports its own operation.

No cache key changes.
