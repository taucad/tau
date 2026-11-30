---
filesystem: minor
---

`serveNodeFsProvider` (`@taucad/filesystem/backend/node`) takes `confineRoot(root)`, and `NodeFsProvider` takes `confineTo`: an admitted root can be served as one child directory only. The root answers a stat and lists that child alone. Any other path under the root is absent to a read (`ENOENT`) and refused to a mutation (`EACCES`). The child itself cannot be removed, renamed or replaced. A link that leaves the child is refused even when it stays inside the root. A watch reports the child only, and the root is never watched natively. The shared `NodeFsAuthorityHost` is claimed on the child, so a server confined to a folder and a server rooted at that folder are one mutation authority, and the authority's own directory may sit beside the folder. A confined root takes no `run` claim (`AUTHORITY_CLAIM_UNSUPPORTED`).

This is how a host serves one folder to a client whose storage model names a project as a directory under a root: it admits the folder's parent and confines it to the folder's name. Nothing changes for a root served whole.

The response schema accepts a void result with no `value` key, the same as one whose `value` is `undefined`: a byte codec that keeps `undefined` apart from `null` leaves the key out. The protocol version is unchanged.
