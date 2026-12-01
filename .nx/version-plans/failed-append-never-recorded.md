---
filesystem: patch
---

On OPFS, an append whose write fails part way (a full disk) now cuts the file back to the length it held before the append and flushes it, so a failed append leaves the file as it was (STO-25 E1a, I1 and P30). A changeset entry that does not apply, failed or uncertain, is no longer recorded in the trust table as whole: its paths stay as open debt, which recovery measures, cuts back or flags, while the entries of the same changeset that applied are recorded as before.
