Project identity working copies W9, follow-up to the stop-ends-wait review. `runtime/project-library-commands.ts`:
`resumeSeparations` takes the library's lifetime signal and, once the held-copy commands have loaded, throws its abort
rather than resuming. `runtime/project-library.ts`: the start passes that signal, so a library stopped while the
commands load, after its wait for a build-skew stop ended, resumes no separation and reports no fault, as one stopped
during the wait already did.

LibraryCatalog.tla does not model a row's separation mark or its recovery. The resume still sends no event and reads no
machine state beyond the existing `stop` region; the abort only ends it. The journal, locks, mutation phases and the
access, discovery and recovery machines are unchanged. No action, guard, invariant or verdict of the model changes. TLC
was not run for this note.

```sha256
6c1c56bbdaaf9885b51f1bdc8d71f44b4652188643fa3752a5ede3fbd0d03765  apps/libs/project-library/src/runtime/project-library-commands.ts
a73047cb207332965152dd6bff7166c80d9f648677907690a48c1b5d0c6a4be0  apps/libs/project-library/src/runtime/project-library.ts
```
