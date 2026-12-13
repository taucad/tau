Project identity working copies W9, third review round (W9 review N1, N5-N7). `runtime/project-library-commands.ts`:
`keepInSync` clears the row's `separating` mark before the revisions half releases the hold, and once the hold is
released a failure to settle the row is logged, not thrown. `makeSeparateProject` refuses a memory row, and
`#finishSeparation` gives up a mark on a memory row without writing its identity, as it does one whose hold record no
longer names the separation or whose directory is gone.

LibraryCatalog.tla does not model a row's project id, its separation mark, the revisions hold or a recorded choice, so
the order of Keep in sync's steps and the refusal of a memory row are outside it. Giving a separation up only removes
the mark, which the model does not see. The journal, locks, mutation phases and the access, discovery and recovery
machines are unchanged. No action, guard, invariant or verdict of the model changes.

```sha256
34c9e9d5b244b50c42f045957f17c5fea906edcf081f03e347ccc1682da1cb1f  apps/libs/project-library/src/runtime/project-library-commands.ts
```
