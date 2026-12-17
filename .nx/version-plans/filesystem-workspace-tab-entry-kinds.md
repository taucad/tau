---
filesystem: minor
---

`@taucad/filesystem` names its folders, tabs, checkouts and entry incarnations by their id kinds (branded ids ID5).

- **Workspaces**: a webaccess project route, storage root, project locator and the `MissingWorkspaceHandleError` name their folder by `WorkspaceId` from `@taucad/project-core/workspace-id`. A configured webaccess route whose workspace id does not parse is skipped and reported with the new `SkippedConfigurationEntry` reason `invalid-workspace-id`. A webaccess scope and mount take `WorkspaceId | ''`: `''` stays the picked folder no workspace names, whose creates are staged. `StorageRootIdentity` keeps the id as text, so a key is still derived for a journaled operation read back unparsed.
- **Checkouts**: `CheckoutRootConfig.checkoutId` and `checkoutRoute` take `CheckoutId`; a configured checkout whose id the kind refuses is skipped as `checkout-rule`, as a slashed id was.
- **Tabs**: `TabId`, `tabIdSchema` and `generateTabId` are new. `ChangeNotice.tabId` and `CrossTabCoordinator.tabId` are `TabId`; this build mints `tab_` and 21 letters or digits, and a notice from a tab on an earlier build, which names itself by a UUID, still reads. A Project Index snapshot keeps the tab ids of its vector (`seqByTab`) as unbranded text, so a snapshot keyed by an earlier build's UUIDs still loads and compares as written.
- **Entry identities**: `EntryIdentity` from `@taucad/filesystem/backend/node` is a kind of 64 lowercase hex digits, minted only by a node provider's observation, as before.
