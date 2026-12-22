---
native-process-core: minor
python-kernel-core: minor
dotnet-kernel-core: minor
picogk: patch
---

`NativeProtocolResponse.requestId` is a `NativeRequestId`, the id a native worker session mints for a request and the worker echoes. A kernel whose response schema declares `requestId: z.string()` declares `requestId: nativeRequestIdSchema` instead; `@taucad/native-process-core` exports the kind and its schema, and `@taucad/native-process-core/request-id` exports them to browser code. The line protocol does not change.

`pythonResponseSchema` (`@taucad/python-kernel-core`) and `DotnetWorkerResponse` (`@taucad/dotnet-kernel-core`) carry the kind.
