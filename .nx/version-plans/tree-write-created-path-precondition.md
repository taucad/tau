---
filesystem: patch
revisions: patch
---

On a checkout only Tau writes (OPFS, IndexedDB), a tree write now also checks, under each path's lock and with the rest of its changeset, that every path it creates still holds no file (STO-25 E1a, property P5). A file another origin created at such a path since the capture stops the changeset whole with `CHECKOUT_CONFLICT`: nothing of it is written, and that file is kept. A path that already holds exactly the file the create writes passes, so a resumed tree write does not conflict with its own earlier landing. A checkout other programs also write (`externallyEdited`) is unchanged. The public `Changeset` type and signatures are unchanged.
