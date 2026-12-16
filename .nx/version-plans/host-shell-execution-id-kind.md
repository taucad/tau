---
host: minor
---

`@taucad/host` reads a shell execution's id where the shell service hands it to a run's revision holds (branded ids ID9): a hold or a release names the execution as a `LeasedShellExecutionName` (`@taucad/project-core/shell-execution-id`), the UUID every shell provider mints or any other non-empty name an earlier lease held, so nothing a lease holds stops being released. An empty id is refused before the revision store is asked, which refused it before. Startup recovery behaves as before.
