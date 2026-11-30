---
filesystem: patch
revisions: patch
---

On a checkout only Tau writes (OPFS, IndexedDB), a tree write now checks under each path's lock that every file it replaces or removes is still the one it captured, and writes nothing of that changeset otherwise (STO-25 E1a, sub-lane 4). A pull, restore or switch there no longer stages a sibling or moves a file aside, and a save that landed after its capture still stops it with `CHECKOUT_CONFLICT`. On a provider that keeps no file mode, only the bytes are compared. A checkout other programs also write (`externallyEdited`, such as a folder on disk) keeps the verified move-aside. A tree write stops at the first changeset that does not land whole. A changeset can also carry a tree write's origin, which the trust table admits only for the owner realm of that root's `treeWrite` row at its generation; any other changeset that names one is refused in failed receipts before it writes. The public `Changeset` type and signatures are unchanged.
