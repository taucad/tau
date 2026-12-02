---
filesystem: patch
---

A rooted view's `trustedEntries` reads the trust table once per answer, and the trust rule reads rule 1 beside rule 2 (each under the table's deadline), with the epoch still read after rule 2; the stat compare it runs no longer reads the rule again for its racy paths. The stat compare now lists only after the rule's first reads and after every Project Index observation of the root then in flight has ended, an index open included, so nothing listed before the answer began merges after its own listing and a file changed meanwhile is never trusted from an older listing. A Project Index listing still places what it found at a path an external change named while it was in flight, and leaves that path unknown. A content-facts measure records nothing over an index entry that changed while it read, so an older stat never replaces a newer one.
