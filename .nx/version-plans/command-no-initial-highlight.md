---
taucad-ui: patch
---

Under a coarse pointer, `Command` opens with no row highlighted until an arrow key or a search moves the highlight, so phone search sheets and menus never light their first row on open. `useIsCoarsePointer` moves to `#hooks/use-coarse-pointer.js`.
