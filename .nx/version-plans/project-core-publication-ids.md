---
project-core: minor
---

`@taucad/project-core/publication-id` declares three new id kinds, each with its own prefix: `PublicationId` (`pub_`), `ProjectShareId` (`shr_`, a cloud link) and `ProjectShareAccessId` (`sga_`, an invitation to a link), with `publicationIdSchema`, `projectShareIdSchema` and `projectShareAccessIdSchema`, which validate and brand, and `generatePublicationId`, `generateProjectShareId` and `generateProjectShareAccessId`, which mint by parse. A value under another kind's prefix is refused.
