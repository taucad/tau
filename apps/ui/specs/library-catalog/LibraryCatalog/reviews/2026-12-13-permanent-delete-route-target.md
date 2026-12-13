Permanent delete by route (W7 review, data loss). `runtime/project-library-commands.ts`: with no locator, a permanent
delete targets only the copy its route binds in the current pass. When that copy is not found, the only copy the pass
found is no longer taken in its place (it may be another working copy of the id); the delete refuses before the journal
is written and asks the person to choose which copy. The single-copy fallback stays only where no route is configured.

In LibraryCatalog.tla a delete removes one directory of its project;
which directory the choice names is outside it, and a refusal before the journal writes nothing the model sees. The
journal, locks, mutation phases and the access, discovery and recovery machines are unchanged. No action, guard,
invariant or verdict of the model changes.

```sha256
494e222bc4ead0a4d771e2f3e4fbfac7b815512cc4d6284904be2596b6d7b642  apps/libs/project-library/src/runtime/project-library-commands.ts
```
