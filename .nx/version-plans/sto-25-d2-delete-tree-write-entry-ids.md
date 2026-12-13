---
revisions: minor
---

A tree write no longer carries entry ids on its changesets (STO-25 D2, operator ruling R-1). The ids were confirmed or voided only through a view's trust table, which trust, off by default, never opened, so they were held and never read. A tree write still reads back every path it wrote and removed, tells `landed` what it verified, fails with `ENGINE_FAILED` on a path it could not verify, and rolls back as before.

Breaking:

- `createApplyTreeEffects` (`@taucad/revisions/apply-tree`) no longer takes the `objectFormat` and `unverified` dependencies. A caller that passed either may drop it.
