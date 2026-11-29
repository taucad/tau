---
agent-host: minor
host: minor
---

Tool calls of one model response now run in the order their inputs require. A tool declares what a call touches as `HostToolDefinition.claims(input)`: resource keys, each shared or exclusive. Calls whose claims do not conflict overlap; calls that conflict run in the order the model wrote them. A build after an edit sees the edit, a read after an edit of the same file sees the new bytes, and edits to different files still overlap.

Breaking: `HostToolDefinition.executionMode` is removed. Use `claims` and `startsEarly` instead. A tool that declares no claims runs alone and never starts before its response ends, so a host tool that was parallel by default must now declare claims to stay parallel. `startsEarly: true` lets a call start while the response still streams, and only when every earlier call of that response did too. New exports: `HostToolClaim` and `undeclaredToolClaims`.

Host tools declare their claims. `prepare_kernel` holds the kernel store and the project, so a build written after it waits for it.
