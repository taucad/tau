Project identity working copies W8. Route access now finds the route's own directory by a `routeKey` field the route's
discovery view sets on that one entry, instead of the view rewriting the entry's project id to the route's key;
`library-access.machine.ts` matches that field and names the ready project by the route's key, as before. No other
entry answers for the route, so the answers it gives (ready, unavailable, the classification of a missing project) are
the same for every pass. `project-library-commands.ts` takes `anotherCopy` on a create, so **Download another copy**
can make a second working copy of a held project id after the person chose it, and a comment changed.

The model abstracts route access to the answer for the route's own row, and a create to a new row with its own key, so
neither change touches an action. No action, guard, invariant or verdict of LibraryCatalog.tla changes.

```sha256
62d487a294ea271e88f893c1c98f4baa204a78e65c22ffa7d9ae8205eed3dd38  apps/libs/project-library/src/machines/library-access.machine.ts
3c6cc7668b6b0daa8f78fea31cfc8e003cb9ff980557a510184f56d742d3d1a8  apps/libs/project-library/src/runtime/project-library-commands.ts
```
