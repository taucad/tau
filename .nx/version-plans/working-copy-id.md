---
project-core: minor
---

`@taucad/project-core/project-id` names the two keys of a project directory as distinct branded types: `ProjectId`, the id a directory's identity record and the cloud carry, and `WorkingCopyId`, a device's own key for one project directory. Neither assigns to the other. `parseWorkingCopyId` validates a minted `wc_` key and refuses a project id, which `projectIdSchema` in turn refuses as a working-copy key; `migratedWorkingCopyId` is the one named conversion that keeps a project id as the key of a row carried over from before working copies; `assumeProjectId` brands an id an identity read already produced.
