---
revisions: patch
---

Comparing the working tree against its head is faster, with the same results:

- The browser adapter walks each tree once while it is among the last few walked, and reuses that listing for the cold open's diff, the live index, the ignore walk's tracked paths and the large-object basis. A failed walk is forgotten and walked again.
- A comparison learns the head's file modes from its tree listing instead of reading every blob in the head. A head that holds a symlink or a submodule is still read whole, as before.
- One listing of the head, shared by callers asking at once, now gives the comparison the head's modes, its tracked paths and its large-object basis.
- Cleaning a large file at a path the attributes track asks for its pointer first, so an unchanged large file is no longer hashed whole as a blob only to find its parent holds the pointer.
- Large files up to 64 MiB are digested with WebCrypto where it is available; larger files, and any digest WebCrypto refuses, take the existing path and get the same pointers and blob ids.
