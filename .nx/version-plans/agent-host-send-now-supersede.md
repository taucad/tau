---
agent-host: patch
---

`@taucad/agent-host` records Send now as a handoff, not a Stop. A `cancel` command takes an optional `supersede: true` (never together with `withdraw`): the person's next message takes over the run. The run's `cancelled` row then carries `TURN_SUPERSEDED` (exported as `turnSupersededCode`), whether or not the turn was kept, instead of `USER_STOPPED`, so no page shows "You stopped this turn" or offers Resume for it. A host older than the field refuses it with `COMMAND_UNREADABLE` and applies nothing.
