---
runtime: minor
---

Breaking (types only): `MachineArtifactReference.projectId` and `MachineListJobsInput.projectId` are a `ProjectId` from `@taucad/project-core/project-id`, not a `string`. The machine channel already refused any other value; parse an id with `projectIdSchema` before naming it in a job, a job read or a watch.
