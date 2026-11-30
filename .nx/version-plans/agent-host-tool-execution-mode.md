---
agent-host: minor
host: minor
---

Tool calls of one model response now give the results they would give if run one at a time in the order the model wrote them. A tool declares one thing, `HostToolDefinition.executionMode`: `shared` calls overlap each other; an `exclusive` call runs alone, in call order; a `sequential` call also never starts before its response has ended, and no call written after it does. A build after an edit sees the edit, a read after an edit sees the new bytes, and reads, builds and captures still overlap.

Breaking: `executionMode` is now `'shared' | 'exclusive' | 'sequential'` (new export `HostToolExecutionMode`); `'parallel'` is removed. A tool that declares none is `sequential`, so a host tool that was parallel by default must declare `shared` or `exclusive` to overlap or to start early.

A call that is still waiting for an earlier call when the run is stopped never runs and is answered as not applied.
