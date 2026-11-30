---
filesystem: patch
---

A browser tab now plants a canary and takes an origin-wide lock around writes it cannot record (STO-25 E1a, sub-lane 3). The trust table keeps an epoch, and an empty `canary-<epoch>-<nonce>` file, its nonce committed with the epoch, is kept in both `.tau-staging` and `.tau/staging` at the OPFS root, which older builds sweep when they start. A new table starts above every canary it finds. When a tab finds no canary for the epoch, it raises the epoch: it takes the Web Lock `tau-fs-unmarked` exclusively only if it is free, plants the next canary and commits the new epoch, all within the table's deadline. A write that the table cannot mark holds that lock shared until the tab's next successful table transaction and removes every canary first. If a canary cannot be removed, the write is refused with `OPERATION_FAILED`. Nothing reads the trust records yet.
