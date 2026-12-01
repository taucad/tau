---
filesystem: patch
---

An OPFS streamed write (`writeFileStream`) whose `move()` fails part way, as Firefox's can, follows the same rule as a large batch write. A stream to a path that did not exist, such as a Git LFS download to a fresh `.partial` file, removes its staged copy when the move fails and the target was still empty or absent just before it (a target another writer made meanwhile keeps the copy), so a failed download no longer leaves a whole copy of the object in the realm's staging directory that later sweeps keep and count. A stream over an existing file under a mark notes its staged copy's name, length and SHA-256 on the mark before the move, as an edit does, so recovery completes the replace from that copy, or flags the path naming it, and removes it once settled. A write that no mark names, such as one under `.git`, reads nothing back and hashes nothing.
