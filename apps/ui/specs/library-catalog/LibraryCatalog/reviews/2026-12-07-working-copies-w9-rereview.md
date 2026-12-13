Project identity working copies W9, second review round. `runtime/project-library-commands.ts`: `#finishSeparation`
writes the new identity only while the copy's own hold record still names the separation (or the identity already
does) and the copy's directory is still there; otherwise it clears the row's `separating` mark, keeps the row's key,
project id and device state, and releases nothing. `resumeSeparations` finishes each marked row and releases each
separated key on its own, so one failure stops no other, and throws the failures once all were tried. `heldCopyChoice`
answers no choice for a row a separation is under way on and counts the distinct projects of a folder's held copies.
`settleHeldChoice` is replaced by `keepInSync`, which releases the copy's hold through its revision client and then
clears the row's separation mark and recorded choice. `hooks/project-manager-provider.tsx` exposes `keepInSync` in
place of `settleHeldChoice`.

LibraryCatalog.tla does not model a row's project id, its separation mark, the revisions hold, the identity record or
a recorded choice. Giving a separation up only removes the mark, which the model does not see; a discovery pass's
planned drop still applies only while the stored row is the one it planned against, so a marked row whose directory is
gone is dropped by a later pass once its mark is cleared, as any vacated row is. The journal, locks, mutation phases
and the access, discovery and recovery machines are unchanged. No action, guard, invariant or verdict of the model
changes.

```sha256
a9bb554e057a5267cf78de97e814f5ad1b36b90e90cc473099ca6d2b40949368  apps/libs/project-library/src/hooks/project-manager-provider.tsx
437c1246f9914fc0d456863e7a548a5026ca0200b8211c3f7d49eaea6e225864  apps/libs/project-library/src/runtime/project-library-commands.ts
```
