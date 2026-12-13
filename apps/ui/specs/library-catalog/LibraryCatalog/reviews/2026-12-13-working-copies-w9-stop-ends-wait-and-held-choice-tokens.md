Project identity working copies W9, review round (W9 review). `runtime/project-library.ts`: the start's wait for a
build-skew stop to end (`until`) takes the library's lifetime signal, so a library stopped while it waits unsubscribes
the wait and resumes no separation, reporting no fault. `runtime/project-library-commands.ts`: `heldCopyChoice` answers
each held copy's hold token (`observed`), and `recordHeldChoice` passes it to the held-copy commands, which skip a copy
whose hold ended since the choice was offered.

LibraryCatalog.tla does not model a row's separation mark, its recovery or a held copy's folder choice. The wait still
only reads the discovery actor's existing `stop` region and sends no new event; the stop's abort only ends that wait.
The journal, locks, mutation phases and the access, discovery and recovery machines are unchanged. No action, guard,
invariant or verdict of the model changes.

```sha256
7f0c704bcd017b6daf7f77eb620513bcd18e251cdfd712a397e86c561757bb02  apps/libs/project-library/src/runtime/project-library-commands.ts
ce9bcacc25cb4f9cca1495ef6403d4b60382ca16bd8117fe66d29d87d7ffa4cc  apps/libs/project-library/src/runtime/project-library.ts
```
