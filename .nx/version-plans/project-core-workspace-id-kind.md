---
project-core: minor
---

`@taucad/project-core/workspace-id` declares the workspace id kind (branded ids ID5): `WorkspaceId`, `workspaceIdSchema`, which validates and brands `wsp_` and 21 letters or digits, and `generateWorkspaceId`, which mints one by parse. A workspace is one folder a person connected to Tau; its id keys the page's handle store, the `webaccess:<workspace id>` storage root, a webaccess project route and `.tau/workspace.json`. The format is the one every build has minted and the marker's schema has always checked.
