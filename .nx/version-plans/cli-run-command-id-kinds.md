---
cli: minor
---

`tau agent` and `tau tui` mint run ids as `run_` ids and command keys as `cmd_` ids, the kinds `@taucad/agent-host` now accepts (branded ids R6); they were UUIDs. `tau agent cancel`, `steer` and `resolve-interrupt` parse the run id they are given before they reach a host: anything else, including a UUID an earlier `tau agent run` printed, exits with `RUN_ID_INVALID` (usage, exit code 2). The TUI keeps the prompt and says so when the transcript's live run was recorded by an earlier version of Tau, rather than sending a command the host would refuse.

An earlier `tau agent` or `tau tui` (`0.1.0-beta.0`, which speaks the version-1 daemon wire) connected to a daemon of this version can still attach to and read a chat, but its `tau agent run`, `steer`, `cancel` and `resolve-interrupt` are refused with `COMMAND_UNREADABLE` and nothing is recorded, because it mints UUID run ids the daemon no longer reads. Upgrade the CLI to this version; there is no compatibility mode.
