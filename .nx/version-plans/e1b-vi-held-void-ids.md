---
filesystem: minor
revisions: patch
---

A tree write's ids reach the trust table's rows only for bytes it verified, and ids it could not verify are voided durably, for every session and tab (STO-25 E1b-VI, rulings 22, 27 and 28). Trust stays off by default; with it off nothing a reader sees changes.

- **`@taucad/filesystem`**:
  - **Held ids.** The ids a changeset carries (`entryIdsKey`, a tree write's) go into each row as `heldIds`, on the authority route and the bare-provider route. No reader takes them, so the row reads as "measure" until the writer confirms them. A writer that dies before it confirms, or finds other bytes, leaves the row measuring. A placement's ids and a checked save's `sha256` reach `ids` directly, as before.
  - **`confirmIds`.** The trust table makes a row's held ids its own in one transaction. It does so only while the row still holds them, carries no flag and no open mark names the path. It does not raise the root version.
  - **`voidIds`.** The trust table strips a row's ids, held or not, in one transaction. Each row keeps its stat, version and flag. When any ids are stripped, the root version is raised, so no answered row computed from them holds or is kept afterwards.
  - **On the rooted view.** Both are offered as optional `RootedFileSystem` members, defined while the trust switch is on.
- **`@taucad/revisions`**: the tree write confirms the paths its read-back proved before it resolves. A write that fails voids the paths it could not verify through the view, before any rollback, and still tells `unverified`. The session-local guard stays as the fallback for a void that failed.
