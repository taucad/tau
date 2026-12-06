Project identity working copies W6, review round 1 (M2 a). A root that is one folder with a root the pass read is
reported `inaccessible` with the reason `alias` and `aliasOf`, the key of the root read. The permanent delete's
root-status check no longer counts such a root as unobserved when the root it names is `complete` in the same pass, so
one alias no longer refuses every sole-copy permanent delete in the library. An alias of a root that is not complete
still refuses, and the alias root itself is never `complete`, so nothing it holds is judged gone and no row is deleted
from it.

The model has no per-root completeness for the delete gate: its gate reads the target's own presence and the pass's
listing, which are unchanged, and the target root must still be complete. No action, guard or verdict changes.

```sha256
7563b9cb565d58032fdc7f239d0ac8f2b59d9044b02e03e2a003b6aa0d5fdcf3  apps/libs/project-library/src/runtime/project-library-commands.ts
```
