Project identity working copies W9 merged with main. `runtime/project-library-commands.ts` takes main's branded
`ProjectId` for a project name's generation (`ProjectNaming.generate`, `#projectName`) beside W9's held-copy commands.

A type of the naming input only: LibraryCatalog.tla does not model a project's name or its generation. The journal,
locks, mutation phases and the access, discovery and recovery machines are unchanged. No action, guard, invariant or
verdict of the model changes.

```sha256
e0a4aba0e71909e15717ba3872c139fcb5bf9bb95ce11c45b23153ea20e6303e  apps/libs/project-library/src/runtime/project-library-commands.ts
```
