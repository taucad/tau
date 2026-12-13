Project identity working copies W9, OQ1 option B: the once-per-folder choice for a copied folder, and lint fixes in the
separation's code. `runtime/project-library-commands.ts` gains `heldCopyChoice`, which reads a held copy's recorded
choice and, when its connected workspace or picked desktop folder holds at least two held copies, the folder's name and
those copies' keys (rows that still carry their byte-copy hold, or whose own `.git` holds a hold record); `recordHeldChoice`,
which records one choice on those rows in one handle-store transaction; and `settleHeldChoice`, which clears a copy's
choice once applied. `resumeSeparations` and `#releaseSeparatedKey` read their awaited values into locals, and the two
private separation steps move to the end of the class. `runtime/project-library.ts` awaits `resumeSeparations` inside
an async function at bootstrap instead of a promise chain, with the same fault report. `hooks/project-manager-provider.tsx`
exposes the three new commands.

LibraryCatalog.tla does not model a row's held choice, the revisions hold or a copy's `.git` evidence. Reading the
choice and the folder's copies writes nothing; recording or clearing a choice writes one optional field on existing rows
and changes none of the catalog's journal, locks, mutation phases, listing or the access, discovery and recovery
machines. A discovery pass that moves a row keeps its stored choice as one of the copy's facts. The bootstrap still
starts the resume after `discoveryReady` and reports its failure as a fault. No action, guard, invariant or verdict of
the model changes.

```sha256
67ef8d4b6980b218e3e4cc47fbe22b152a862d6004bf2fc4402ceeb0c63b66d5  apps/libs/project-library/src/hooks/project-manager-provider.tsx
01f3e04fa33cc76b7124266821493d0f45a5b8fb5a2e0a154f8aa32e22a87ad4  apps/libs/project-library/src/runtime/project-library-commands.ts
689db12073f0d0721a5012d908a1b74444712bf56d1a717fd5dc6819c6b7f69c  apps/libs/project-library/src/runtime/project-library.ts
```
