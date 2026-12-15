# @taucad/ids

Branded id kinds for Tau: the `Id` and `IdSchema` types, `idSchema`, the id formats, the prefix table and the mints. Private; each publishable owner bundles what it imports.

A module that owns a kind declares it once, with the helper:

```ts
import { generatePrefixedId, idPrefix, idSchema, prefixedIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

export type ProjectId = Id<'ProjectId'>;
export const projectIdSchema: IdSchema<ProjectId> = idSchema(
  prefixedIdFormat({ prefix: idPrefix.project, noun: 'project id' }),
);
export const generateProjectId = (): ProjectId => projectIdSchema.parse(generatePrefixedId(idPrefix.project));
```

| Export                                                   | Use                                                                                                                                                                                                                 |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Id<'Name', Base?>`                                      | The kind's type; declared once as `export type Name = Id<'Name'>`                                                                                                                                                   |
| `IdSchema<T>`                                            | The kind schema's declared type; compiles on the `zod` `^4.1.0` peer range                                                                                                                                          |
| `idSchema(format)`                                       | Brands a format as one kind's schema; the only `.brand()` call in the workspace                                                                                                                                     |
| `prefixedIdFormat`                                       | `<prefix>_` and 21 letters or digits: ids Tau mints and only Tau stores                                                                                                                                             |
| `sha256DigestFormat`                                     | `sha256:` and 64 lowercase hex digits: content digests                                                                                                                                                              |
| `gitObjectIdFormat`                                      | 40 or 64 lowercase hex digits: git object ids (SHA-1 or SHA-256 repositories)                                                                                                                                       |
| `opaqueIdFormat`                                         | A bounded string: ids a client chooses or another system mints. `alphabet: 'any'` admits any character, bounding only the length, for ids that embed text Tau does not choose (provider tool-call ids, message ids) |
| `idPrefix`, `IdPrefix`                                   | One prefix per minted kind; a shared prefix is a compile error                                                                                                                                                      |
| `generatePrefixedId`, `randomUuid`                       | The mints                                                                                                                                                                                                           |
| `@taucad/ids/testing`: `examplePrefixedId(prefix, seed)` | A well-formed, deterministic fixture id                                                                                                                                                                             |

The rule is [TypeScript policy § 14](../../docs/policy/typescript-policy.md); `tau-lint/branded-id-field`, `tau-lint/branded-id-signature`, `tau-lint/id-declaration` and `scripts:check-id-kinds` enforce it.
