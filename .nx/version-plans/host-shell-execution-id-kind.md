---
host: minor
---

`@taucad/host` reads a shell execution's id where the shell service hands it to a run's revision holds (branded ids ID9): a hold or a release names the execution as a `LeasedShellExecutionName` (`@taucad/project-core/shell-execution-id`), the UUID every shell provider mints or any other name of 1 to 8192 characters an earlier lease held, so nothing a lease holds stops being released. An id that is missing or that no lease could name is refused before the revision store is asked, with its own message ("That command has no execution id…"), where the revision store refused it before. Startup recovery behaves as before.
