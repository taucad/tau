---
revisions: minor
filesystem: minor
host: minor
agent-host: patch
---

A project's revisions run per working copy (project identity working copies W4): the device's key for a directory names its routes, liveness marks and lease sections, and the project id names it to the cloud. Every key is still its project id's migrated key, so no route, lock or stored entry moves for an existing profile.

In `@taucad/revisions`:

- `RevisionActorsOptions` gains `workingCopyId` (the live route `/projects/<workingCopyId>`, the root's marks `tau:revisions-root:<workingCopyId>:…` and lease sections `tau:revisions-lease:<workingCopyId>:…`; the project id when absent), `cloudHeld: { devices }` (the record devices seen when the copy was found to be a byte copy) and `onOpened`. While one of those devices is still current, the copy's first open records the hold in its own `.git/tau-cloud-hold.json` with the cloud remote it removes, drops its inherited linked-checkout records (`RevisionPort.forgetCheckouts`, new and optional), retires its record devices and removes that remote; a record left `completing` is finished at the next open. From detection until the person chooses, a listing, fetch or push of the cloud remote (by its name or its address) and any write that records one are refused with the new code `CLOUD_HELD`; `guardCloudHold` and `hasCloudHold` are exported for a host's other transports. `onOpened` reports the copy's own record devices, current and retired, and whether it is held, at every open (`WorkingCopyOpened`, exported).
- A push re-reads the directory's `.tau/project.json` and is refused with the new code `PROJECT_CHANGED` when it names another project or cannot be read. Both new codes are terminal for sync.
- Breaking: linked checkouts record where their tree is (OQ6). `IsomorphicGitCheckoutOptions.root` is called with the checkout id and the tree's place in the storage root, and gains `workingCopyId`, `routePrefix` and `trees` (the storage root's files and the owning directory, `CheckoutTreeArea`). With `trees`, a new tree is allocated an unused name under `.tau/checkouts/<projectId>/`, its record is written to `.git/tau-checkouts/`, each tree carries an owner marker naming its owner's record devices, a record whose tree is missing or another live copy's is dropped, and a tree whose owner moved is taken back only by a copy holding one of those devices. `Checkout.tree` and `RevisionBranchFacet.checkoutTree` carry the tree's place. The native port gives a tree a suffixed name when its branch's name is taken, derives a linked checkout's id from its branch, drops a worktree whose tree belongs to another existing repository or is gone, reconnects one whose owning repository moved (`git worktree repair`), keeps one it cannot read, and reports `tree` when `NativeGitCheckoutOptions.treesInRoot` names the directory's place.

Breaking in `@taucad/filesystem`: a linked checkout's route is `/checkouts/<routeId>/<checkoutId>`. `checkoutRoute(routeId, checkoutId)` takes the working copy's key, `parseRoute` reads a checkout's id as `<routeId>/<checkoutId>`, and a `CheckoutRootConfig` mounts under its project route's `routeId`. The directory only mounts make (`/checkouts/<routeId>`) lists, stats and exists. `MountTable.getChildNamesUnder` is new.

In `@taucad/host`: `ProjectRevisionsOptions` and `ProjectHostOptions` gain `workingCopyId` and `checkoutsInRoot`, and the projection names linked checkouts `/checkouts/<key>/<id>`.

In `@taucad/agent-host`: the refusal table knows `CLOUD_HELD` and `PROJECT_CHANGED`.
