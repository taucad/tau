`adoptProject` answers a project whose `id` is typed as the working copy key it always was. A manifest with no remembered row answers `migratedWorkingCopyId` of its project id, which is the same text as before, so no value changes. The model abstracts neither the answer's type nor this field: it covers which row an adoption keeps and when the listing is read again, and both steps are untouched. The model is unchanged, and TLC was not run for this note.

```sha256
89e0e437ad5e664cc684138687671752187a3f4e5ec2af1f5ccc229d3c7504a8  apps/libs/project-library/src/runtime/project-library-commands.ts
```
