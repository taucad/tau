---
filesystem: minor
revisions: patch
---

A tree write's ids reach the trust table's rows only for bytes it verified, and ids it could not verify are voided durably, for every session and tab (STO-25 E1b-VI, rulings 22, 27 and 28). Trust stays off by default; with it off nothing a reader sees changes.

- **`@taucad/filesystem`**:
  - **Held ids.** The ids a changeset carries (`entryIdsKey`, a tree write's) go into each row as `heldIds`, on the authority route and the bare-provider route. No reader takes them, so the row reads as "measure" until the writer confirms them. A writer that dies before it confirms, or finds other bytes, leaves the row measuring. A placement's ids and a checked save's `sha256` reach `ids` directly, as before.
  - **`confirmIds`.** The trust table makes a row's held ids its own in one transaction. It does so only while the row is still the writer's own record: held ids equal, field by field, to the ones it carried, at the version its record stamped, with no flag and no open mark naming the path. Another record since, even one holding the same ids, is never confirmed. It does not raise the root version.
  - **The recorded version.** The authority route's changeset receipt carries the root version its record stamped, under `Symbol.for('tau.fs.receipt.recordedVersion')`, when the changeset touched one root and its record committed. The bare-provider route carries none, so nothing confirms its held ids and its rows measure.
  - **`voidIds`.** The trust table strips a row's ids, held or not, in one transaction. Each row keeps its stat, version and flag. When any ids are stripped, the root version is raised, so no answered row computed from them holds or is kept afterwards.
  - **On the rooted view.** Both are offered as optional `RootedFileSystem` members, defined while the trust switch is on. Each runs under the table's deadline, merged with the caller's signal, so a stalled table rejects and never holds a write.
- **`@taucad/revisions`**: the tree write confirms the paths its read-back proved before it resolves, each with the ids it carried and the version its own changeset's record stamped. A path it did not record itself, such as a resumed write's own earlier landing, is not confirmed and measures. A write that fails voids the paths it could not verify through the view, before any rollback, and still tells `unverified`. A confirm or void that fails never stops the write from resolving, rolling back or releasing. The session-local guard stays as the fallback for a void that failed. A fill no longer carries the SHA-256 its pointer names, which nothing here hashed; only the blob id hashed from its bytes is carried, and a measure fills in the SHA-256.
