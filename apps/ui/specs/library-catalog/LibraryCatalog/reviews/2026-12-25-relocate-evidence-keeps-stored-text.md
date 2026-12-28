A folder's identity record is read as whatever project it names. Text no current project id parses was read as no project
at all, so a folder that holds only such projects was asked about as an empty one. It is now asked about as a folder that
holds different projects.

A binding still matches a folder's project only by the same id, so which projects a relocate moves did not change, only
which of its two questions the person is asked. LibraryCatalog.tla does not model relocating a workspace, so the model is
unchanged, and TLC was not run for this note.

```sha256
2bd6f6cdf9a86eab24b92ec83bcf6ffd7a213ed34dd05799401483ac190f26df  apps/libs/project-library/src/runtime/project-library-workspace.ts
```
