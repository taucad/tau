---
filesystem: patch
---

An OPFS replace whose `move()` throws after it emptied or removed the target, as Firefox's can, no longer deletes its staged copy while the writer is alive. The staged file is removed only when the target is still as the move found it; otherwise it is kept, the write fails with `EIO`, and its mark stays open so the realm's next record completes the replace from the staged copy or flags the path.

Completing a replace from its staged sibling answers `absent`, not `parent-gone`, when the sibling's move finds no entry but the target's directory still exists: the sibling vanished just before the move.
