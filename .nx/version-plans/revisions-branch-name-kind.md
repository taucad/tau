---
revisions: minor
---

`@taucad/revisions` names branches by the `RevisionBranchName` kind (branded ids ID3) where a branch is a port's fact: `RevisionHead.branch`, `Checkout.branch`, `AddCheckoutInput.branch`, `RevisionGitOperation.branch`, a conflict record's `line` and `into`, `setHead`, `checkoutIdOfBranch`, the checkout machine's branch and the root's checkout status, `RevisionLogRequest.branch` and `RevisionGraphRequest.branches`. `revisionBranchNameSchema` is exported beside `revisionBranchName`. Names are parsed where they arrive: a ref listing or HEAD whose short name git would refuse as a branch reads as no branch (detached), a browser checkout record whose branch does not parse is set aside unlisted and unchanged, a native worktree on such a branch is not listed, and `parseConflictLine` sets aside such a line (it now also returns the parsed `line`); `conflictLineOf` returns a `RevisionBranchName`. The branch verbs' effects (`addCheckout`, `applySwitch`, `rename`, a merge's conflict line) parse the name a person or caller asked with and refuse one git would refuse with the new `BRANCH_NAME_INVALID` code, before anything is written.

A merged branch's prior head (`BranchMergeActorOutput.before`, the branch machine's `merged.before` and its `toast.branch` `before`) is a `RevisionId`.
