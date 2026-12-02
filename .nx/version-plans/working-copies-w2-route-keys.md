---
filesystem: minor
project-core: minor
---

A project route is addressed by its own route id and verified against the project id its directory holds (project identity working copies W2). Every route id is still its project id's migrated key, so no route, lock or stored entry moves.

Breaking in `@taucad/filesystem`:

- `ProjectRootConfig` requires `routeId: WorkingCopyId` beside `projectId: ProjectId`; the route mounts at `/projects/<routeId>`. `PermanentDeleteProjectDirectoryInput` and `verifyProjectRoute` take both keys (`ProjectRouteKeys`, newly exported). An entry whose keys do not parse is skipped and reported as `invalid-project-id`, and a skip report names its `routeId`.
- Discovery no longer reports `duplicate-id`: every directory that carries an id is a `valid` entry at its own locator, and copies of a shared id still carry `modifiedAt`. Entry and result project ids are `ProjectId`.
- `projectRoute(routeId)` takes a `WorkingCopyId`; `parseRoute` also returns an id route's `head`.
- `UnboundProjectRouteError` carries `route` (`/projects/<routeId>`) instead of `projectId`, and `CrossTabCoordinator.notifyProjectUnavailable` takes the route.
- `verifyAbsent`, `adoptProjectDirectory`'s `id` and the pending commit's `projectId` take a `ProjectId`.

Breaking in `@taucad/project-core`: the identity machine's `preferredProjectId`, its results' `projectId`, `expectedProjectId` and `actualProjectId`, `InitializeProjectIdentityInput.projectId` and `ProjectManifestConversionInput.projectId` are `ProjectId`; parse a string with `projectIdSchema` before passing it.
