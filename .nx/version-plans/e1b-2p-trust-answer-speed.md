---
filesystem: patch
---

A rooted view's `trustedEntries` answers faster and reads the trust table once per answer. The Project Index's stat walk keeps up to 16 directory listings in flight as a rolling pool, so a slow directory no longer holds up the rest of its level; the trust rule reads rule 1 beside rule 2, with the epoch still read after rule 2; and the stat compare it runs no longer reads the rule again for its racy paths. The stat compare now always lists after the rule's first reads: an index open already under way is awaited and the root compared again, so a file changed after that open listed it is never trusted from the older listing. Project Index merges are monotone in the order observations began: a slower observation that began earlier never overwrites what a later one merged, for every index consumer.
