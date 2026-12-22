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
| `readStored(schema, value, onSetAside?)`                 | One stored value: the kind, or `undefined` for a value its schema refuses. Never throws                                                                                                                             |
| `readStoredRows(rowSchema, rows)`                        | Stored rows, each alone: the ones that parse, and the ones set aside with their index, value and issues                                                                                                             |
| `absentIfRefused(schema, onSetAside)`                    | A field of a view of a stored record: absent when its kind refuses it, so the rest still reads                                                                                                                      |
| `warnSetAsideOnce(message)`                              | An `onSetAside` that warns once per refused value, bounded, naming the field and never the value                                                                                                                    |
| `prefixedIdAlphabet`, `prefixedIdBodyLength`             | The body `generatePrefixedId` mints, for an owner that derives an id                                                                                                                                                |
| `@taucad/ids/testing`: `exampleId(schema, seed)`         | A well-formed, deterministic id of any kind for a test                                                                                                                                                              |

## Reading stored ids

A value an earlier build wrote is never refused whole, hidden, lost or rewritten. A kind's format admits only today's shape, so the read answers for older ones:

```ts
import { absentIfRefused, readStored, readStoredRows, warnSetAsideOnce } from '@taucad/ids';

// One value: the kind or undefined.
const projectId = readStored(projectIdSchema, localStorage.getItem('last-project'));

// Rows: an older one is set aside alone, and a refused field reads as absent.
const jobRowSchema = z.object({
  projectId: projectIdSchema,
  runId: absentIfRefused(runIdSchema, warnSetAsideOnce("[jobs] a job row's run id is not one, so it is set aside")),
});
const { rows, setAside } = readStoredRows(jobRowSchema, stored);

// Old work that must still finish: a legacy kind beside the current one, never a wider format.
export type StoredRunId = RunId | LegacyRunId;
export const storedRunIdSchema: z.ZodType<StoredRunId, string> = z.union([runIdSchema, legacyRunIdSchema]);
```

`absentIfRefused` is for a **view** of stored data. Never put it in a schema whose output is written back, hashed or compared: the refused value is gone from what it reads, so writing that would lose it. There, use a legacy kind, or keep the stored record beside the parsed one. The test: parse, save, parse again, and the older value is still there.

These are for stored values only. On a wire, use the kind's schema, so a caller's mistake is refused.

## Ids in tests

```ts
import { exampleId } from '@taucad/ids/testing';

const projectId = exampleId(projectIdSchema, 'a'); // 'proj_a00000000000000000000'
const chatId = exampleId(chatIdSchema, 'chat-1'); // 'chat-1': the kind accepts the seed itself
```

The rule is [TypeScript policy § 14](../../docs/policy/typescript-policy.md); `tau-lint/branded-id-field`, `tau-lint/branded-id-signature`, `tau-lint/id-declaration` and `scripts:check-id-kinds` enforce it.
