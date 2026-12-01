---
agent-host: patch
---

An automated run can shrink a run's liveness bounds with `TAU_E2E_RUN_TIMING_SCALE`, a factor in (0, 1] read from a Node process's environment. The heartbeat (`runHeartbeatMilliseconds`) and the staleness bound (`foreignRunStaleMilliseconds`) shrink by the same factor, so a dead writer goes stale sooner while a live writer still never looks stale. Any other value, or none, leaves both at their defaults.
