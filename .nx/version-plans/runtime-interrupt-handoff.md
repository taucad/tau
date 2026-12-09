---
runtime: minor
picovoxel: minor
---

A superseded build now stops its running native call on a worker thread, instead of after the call returns, when the kernel's interrupt words are in shared memory.

- `@taucad/runtime`: `KernelRuntime.armInterrupt(interrupt)` takes a build's interrupt words (`{ buffer, index }`, the call word at `index` and the cancel word after it) and the epoch its calls capture. When the words are a `SharedArrayBuffer` and the host cancels across threads, the worker hands them to its client once, and a client abort of that build raises the cancel word to the epoch from the client thread. It returns false otherwise, and the build stops between calls, as before. The types `KernelInterrupt` and `KernelInterruptWords` are exported from `@taucad/runtime` and `@taucad/runtime/kernel`.
- `@taucad/runtime`: `nodeWorkerTransport` and `webWorkerTransport` receive the new worker notification `interruptWords` and stop the armed build when they abort a superseded or timed-out native operation. In-process, Electron and WebSocket transports, and hosts without shared memory, are unchanged.
- `@taucad/picovoxel`: a build on the multi artifact arms its interrupt, so an edit that supersedes a running offset, voxelize or mesh call stops it inside the call. The serial artifact stops between calls, as before.

No cache key changes.
