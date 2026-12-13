---
host: minor
---

Breaking (types only): the project a host's print tools name is a `ProjectId` from `@taucad/project-core/project-id`. `HostToolRegistryOptions.projectId`, `projectIdOf`, `LocalMachines.projectOf`, `ProjectRevisionsOptions.projectId` (and so `ProjectHostOptions.projectId`) take or return one, and `resolveNodeProjectIdentity` returns one. A registry that only lists tools for a host whose calls name their own project names no project, so a print misrouted to it is refused before anything is read or sliced.
