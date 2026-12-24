---
viewer: patch
---

The BRep table view loads the next table without waiting for the edge search of the one before it.

- **Loads and checks first.** In the table worker they go ahead of an edge search, which goes on afterwards. The search of a table that is being replaced ends as soon as the next artifact arrives.
- **Long searches.** The worker says every second that it works, so the 10-second silence limit ends only a worker that hangs.
- **After a refused table** the view counts as showing a model again also when the table is drawn before the host's `updateArtifact`.
