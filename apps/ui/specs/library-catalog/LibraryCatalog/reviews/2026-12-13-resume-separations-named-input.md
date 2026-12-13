Project identity working copies W9, follow-up to the stop-ends-held-commands-load review.
`runtime/project-library-commands.ts`: `resumeSeparations` takes a named `ResumeSeparationsInput` (`{ signal? }`)
instead of a sole positional `AbortSignal` (Library API Policy §4). `runtime/project-library.ts`: the start passes
`{ signal: this.#lifetime.signal }`. The abort is still checked once the held-copy commands have loaded, so a library
stopped while they load resumes no separation and reports no fault, as before.

The change is to the call's shape only. LibraryCatalog.tla does not model a row's separation mark or its recovery; the
resume still sends no event and reads no machine state beyond the existing `stop` region. The journal, locks, mutation
phases and the access, discovery and recovery machines are unchanged. No action, guard, invariant or verdict of the
model changes. TLC was not run for this note.

```sha256
9a1638198fb2435b14de736c9544fe646960d534325d7a0a6e212ed4c55a2bb9  apps/libs/project-library/src/runtime/project-library-commands.ts
7cb0eccddca74dc76266b4f368e4106600025c37c35c1b8915122dbd33b8f92f  apps/libs/project-library/src/runtime/project-library.ts
```
