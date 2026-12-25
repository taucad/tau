The operation id kind moved to a package both the library and the filesystem name it from.
`runtime/project-library-workspace.ts` imports `OperationId` and `generateOperationId` from
`@taucad/project-core/operation-id` instead of the library's own pending-operation types. Only the import lines
changed: the format (`op_` and 21 letters or digits), the mint and every use of an operation id in the file are as they
were.

LibraryCatalog.tla names a journal row by its project, its operation kind and its place, never by an operation id. No
action, guard, invariant or verdict of the model changes. The model is unchanged, and TLC was not run for this note.

```sha256
bd6374b3b044843c3074ee0e5c3db1982fe765bf854795226a51c67557403e9b  apps/libs/project-library/src/runtime/project-library-workspace.ts
```
