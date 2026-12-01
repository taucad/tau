---
host: minor
---

The `agent` route refuses an upgrade that names a project the daemon does not work in. A page a daemon served names its project's absolute root and id on its dial, as `root` and `project` query parameters (`agentUpgradeProjectParameters`, exported), and the daemon answers 403 before any frame unless the root is the folder it serves and, where it serves that folder to its page, the id is that folder's project id. A dial that names neither is admitted as before, so the relayed and loopback placements are unchanged.
