---
revisions: minor
---

`@taucad/revisions` names the branches a status projection lists by the `RevisionBranchName` kind (branded ids ID3): `RevisionLine.name`, `RevisionBranchFacet.name` (`RevisionStatusProjection.branches[].name`), the root machine's `branchesFetched` event and `availableBranches`, and the sync machine's fetch output. A fetched ref git made but `revisionBranchNameSchema` refuses is left out of the list instead of being shown under a name nothing can address. `trunkBranchName` is the branch a project's history starts on, for a consumer that compares a branch with the trunk. `branchVerb.branch` stays text: it also holds the name a person proposed for a branch not yet created.
