---
cache-core: minor
---

`@taucad/cache-core` declares its digests as id kinds (branded ids ID4): `ContentDigest`, `ActionDigest` and `SceneDigest` are `Id` kinds over `sha256:` text, and `contentDigestSchema`, `actionDigestSchema` and `sceneDigestSchema` are exported beside the mints. Each schema admits exactly what `contentDigest`, `actionDigest` and `sceneDigest` admitted, `sha256:` and 64 lowercase hex digits, and brands it; a value gets a kind only from a mint, `digestContent`, `digestAction`, `digestScene` or a parse, never a cast. The three kinds stay distinct from each other and from `string`. The mints' refusal is unchanged.

Breaking:

- `zod` `^4.1.0` is a new required peer dependency.
- The digest types are no longer branded with a `unique symbol`. A value typed by an earlier build's declaration is not assignable to the new kind; parse it with the kind's schema or mint.
