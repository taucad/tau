---
filesystem: minor
---

Build the E1b trust rule, its switch and the precondition from rows (STO-25). Trust stays off by default; nothing changes until a realm turns it on.

- **The trust switch.** A `WorkspaceFileService` made with `trust: 'on'` answers from rows only where the switch allows it: a Blink engine (the Chromium family), a trusted registration and Web Locks. Otherwise a rooted view's `trustedEntries`, `measure`, `answered`, `keepAnswered` and `flagged` stay undefined, as before.
- **The rule.** `trustedEntries` runs the stat compare, reads rules 1 and 2, then one snapshot of the root's rows, marks, version and epoch, and answers each file trusted (its row's stat, version and ids) or untrusted with its reason. A path an open mark names, a newer row, a flagged row, a tombstone, another epoch, a stat mismatch or a row without ids is never trusted, and rules 1 and 2 are read again before the answer.
- **The measure and the flagged paths.** `measure` reads each file by the reader protocol and hands the record to the table, passing its refusal through; `flagged` lists the paths recovery flagged as possibly incomplete.
- **The precondition.** On the authority's `apply`, a tree write's precondition is answered from a trusted row without reading the file, and rule 2 is read again under the token before the write; if it no longer holds, the path is measured. `applyChangesetToProvider` still measures every path.
- **The notice.** `ChangeNotice.version` carries the root version a changeset committed, only when it touched exactly one root.
- **What a changeset hands the write seam.** Each path's operation reaches its mark on the authority route (a path two entries name differently gets none), and a checked write and a checked delete name theirs; a tree write's entry ids reach the rows on both changeset routes, rekeyed to provider paths.
