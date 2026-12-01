---
filesystem: patch
---

Recovery of a dead realm's staged replace no longer records a file that no row recorded as removed. When the replace's target is empty or absent and it is not completed from its staged sibling, the path is recorded unflagged only when the replace completed, its directory is gone, or its row records the whole old version as it is. Otherwise the path is flagged possibly-incomplete and the sibling is kept, so the start's sweep no longer removes what may be the only whole copy. A sibling that fails its check, cannot be moved, or was not checked because the epoch moved is always kept. Bytes written to the target after recovery found it empty are recorded only when they are the noted new version; other bytes are flagged.
