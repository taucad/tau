---
host: minor
---

`@taucad/host` names checkouts by the `CheckoutId` kind (branded ids ID3): `ProjectRevisions.changed` takes a `CheckoutId`, and a `pinTo` or `discardBranch` request whose `checkoutId` is not a checkout id is refused with `INVALID_REVISION_REQUEST` before it reaches the revision root. `RevisionSaveOutcome` and `RevisionOpenOutcome` carry their `revisionId` as a `RevisionId`.
