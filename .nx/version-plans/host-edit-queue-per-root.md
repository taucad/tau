---
host: minor
---

Several `edit_file` calls on one file no longer refuse each other with `EDIT_CONFLICT`. An edit's read, plan and commit are now one transaction under the file's claim, so three or more edits started together all commit, each on the bytes the one before it wrote. An edit that still conflicts was beaten by a writer outside the host's tools, and its message says so.

The edit queue is one per physical root, not one per registry. A host that builds more than one registry over a root passes the same owner to each: new `createHostRootMutationQueues()` and `HostToolRegistryOptions.mutations`. `createProjectHost` does this for its own registry and for every placement's. A registry given no owner keeps a queue of its own, as before.
