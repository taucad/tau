---
filesystem: patch
---

On OPFS, a realm's next start now recovers what a writer that died left before it removes that writer's staged files (STO-25 E1a, sub-lane 5). A writer is judged dead only when its owner lock is free. Each edit's mark now names the staged copy it is about to move, with its length and digest, so a replace killed inside its move (Firefox can leave the file empty) is completed from that copy instead of losing it; a copy that fails its check is kept and the path is flagged as possibly incomplete. A full-disk edit written in place is flagged on its mark, and refused with the file untouched when its mark cannot take the flag. Completing a replace from a staged copy is refused, typed (`EREPLACE`), unless an open mark says that copy is the replace's content. A realm also clears its own unrecorded writes at its next successful record, and each write is recorded before its scope closes.
