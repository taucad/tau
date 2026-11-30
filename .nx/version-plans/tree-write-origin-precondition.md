---
filesystem: patch
revisions: patch
---

A tree write now checks, under each path's lock, that every file it replaces or removes is still the one it captured, and writes nothing of that changeset otherwise (STO-25 E1a, sub-lane 4). This replaces the move-aside: a pull, restore or switch no longer stages a sibling or moves a file aside, and a save that landed after its capture still stops it with `CHECKOUT_CONFLICT`. A changeset can also carry a tree write's origin, which the trust table admits only for the owner realm of that root's `treeWrite` row at its generation; any other changeset that names one is refused before it writes. The public `Changeset` type and signatures are unchanged.
