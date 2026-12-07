---
revisions: patch
---

A write to a clean checkout is compared before the checkout reports it `dirty`. `checkoutMachine` now runs that comparison inside `clean`, in the new `clean.comparingWrite` state, so a content-change event that changes no byte no longer reports `dirty` and then `clean` again. A camera save that rewrote the project with its own bytes did exactly that, and every subscriber saw `projectDirty` turn on and off. Only a comparison that finds bytes the head does not carry, or a capture that fails, reports `dirty`, and the idle window starts from there. A head re-read that finds writes a clean checkout never compared runs the same comparison inside `clean` against the new head, so it reports `dirty` only when the bytes differ. A `cut` during the comparison behaves as it did before, and a write to an unborn line, which has no head tree to compare with, is `dirty` at once.
