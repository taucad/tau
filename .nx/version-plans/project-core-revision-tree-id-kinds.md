---
project-core: minor
---

`@taucad/project-core/revision-id` declares `RevisionId` on the ids helper (branded ids ID3): `revisionIdSchema` validates and brands, and `revisionId(value)` is its parse, which now throws a `ZodError` rather than a `TypeError` for a value that is not one. The format is unchanged: 1 to 256 letters, digits and `. _ : -`, starting with a letter or digit, because a revision id is the head a host's git store printed. `@taucad/project-core/checkout-id`'s `treeIdSchema` now admits only a git tree object id: 40 lowercase hex digits in a SHA-1 repository, 64 in a SHA-256 one.
