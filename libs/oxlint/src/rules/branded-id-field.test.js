import path from 'node:path';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { adviceFor } from '../utils/id-kinds.utils.js';
import { brandedIdFieldRule } from './branded-id-field.js';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
  },
});

const source = 'packages/agent-host/src/wire/commands.schema.ts';

/*
 * Known gap, deferred from the ID1 review; recorded with F-f in the program handoff (Tau Brain,
 * `research/artifacts/project-library-fast-path/handoff/resume.md` § 3):
 * - m4: a Zod re-export that evades `zodReexport` (through an object, a function's return or a second module's
 *   re-export of a wrapper) still lets its importer write an id field as `z.string()` unseen.
 */

/**
 * @template {{ filename?: string }} T
 * @param {T[]} cases
 * @returns {T[]}
 */
const inSource = (cases) => cases.map((testCase) => ({ filename: source, ...testCase }));

describe('branded-id-field', () => {
  it("requires an id field in a Zod object to use its kind's schema", () => {
    ruleTester.run('branded-id-field', brandedIdFieldRule, {
      valid: inSource([
        { code: 'z.object({ projectId: projectIdSchema })' },
        { code: 'z.object({ routeId: workingCopyIdSchema.optional() })' },
        { code: 'z.object({ chatIds: z.array(chatIdSchema) })' },
        { code: 'z.object({ kernelId: z.enum(kernelIds) })', name: 'closed set' },
        {
          code: 'z.object({ componentId: z.string() })',
          options: [{ notIds: ['componentId'] }],
          name: 'an author-chosen name',
        },
        { code: 'z.object({ tool_call_id: z.string() })', name: 'a third-party payload field' },
        { code: 'z.object({ name: z.string() })' },
        {
          code: 'z.object({ hostId: z.number().int(), jobId: z.coerce.number().optional(), rowIds: z.array(z.int()) })',
          name: 'a numeric key',
        },
        {
          code: 'const githubNumber = z.number().int().positive();\nz.object({ hostId: githubNumber, rowIds: z.array(githubNumber) })',
          name: 'a numeric key named by its own constant',
        },
        {
          code: 'z.object({ hostId: z.number().int().optional().refine((n) => n > 0) })',
          name: 'a numeric key with a check after a wrapper',
        },
        {
          code: 'z.object({ runId: absentIfRefused(runIdSchema, warn), chatId: absentIfRefused(chatIdSchema, warn).nullable() })',
          name: 'a stored field read as absent when its kind refuses it',
        },
        {
          code: 'z.object({ executionId: z.string().min(1) })',
          filename: 'libs/sandbox/src/shell/provider.ts',
          name: "a name the exemption table lists for this file's fields",
        },
        { code: '({ projectId: z.string() })', name: 'not a zod object' },
        // Beyond the blueprint's cases:
        {
          code: 'z.object({ digest: contentDigestSchema, source: sourceDigestSchema.nullable() })',
          name: 'digest kinds',
        },
        { code: 'z.object({ projectId: ids.projectIdSchema })', name: 'a namespaced kind schema' },
        { code: 'z.object({ chatIds: chatIdSchema.array().readonly().default([]) })', name: 'chained wrappers' },
        { code: 'z.object({ messageIds: z.array(messageIdSchema).min(1) })', name: 'a bounded array of a kind' },
        {
          code: 'z.object({ projectIds: projectIdsSchema.min(1) })',
          name: "a bounded reference to a kind's array schema",
        },
        { code: 'z.object({ chatIds: ids.chatIdsSchema.nonempty() })', name: "a non-empty member kind's array schema" },
        { code: 'z.object({ chatIds: chatIdSchema.array().nonempty().max(8) })', name: 'a bounded kind array' },
        {
          code: 'z.object({ runId: z.union([runIdSchema, legacyRunIdSchema]).optional() })',
          name: 'a union of kinds',
        },
        {
          code: "z.object({ revisionId: z.union([revisionIdSchema, z.literal('')]) })",
          name: 'a kind, or a fixed word that stands for none',
        },
        { code: 'z.object({ id: chatNameSchema.optional() })', name: "a kind's schema that is not named an id" },
        {
          code: "z.object({ runId: z.string().min(1).describe('The run.').pipe(runIdSchema).optional() })",
          name: "text for a model piped into its kind's schema",
        },
        {
          code: "z.object({ mode: z.union([z.literal('a'), z.literal('b')]), paneId: z.union([z.literal('a'), z.enum(more)]) })",
          name: 'a union of closed sets',
        },
        { code: "z.object({ providerId: z.literal('openai').optional() })", name: 'a literal' },
        { code: 'z.object({ projectId: makeProjectIdField() })', name: 'an unknown factory call is not judged' },
        {
          code: 'z.object({ projectId: z.string() })',
          filename: '/outside-any-workspace/apps/ui/app/x.ts',
          name: 'an absolute path with no nx.json above it is outside the workspace',
        },
        {
          code: 'z.object({ projectId: z.string() })',
          filename: path.join(process.cwd(), 'scripts/apps/ui/x.ts'),
          name: 'an apps directory below the workspace root is not apps/',
        },
        {
          code: "import { z } from 'zod'; const row = { projectId, chatId: input.chatId, runId: makeRunId() };",
          name: 'plain data in a module that imports zod',
        },
        {
          code: "import { z } from 'zod'; z.object({ kindId: z.nativeEnum(Kind), hostId: z.literal(['a', 'b']) });",
          name: 'nativeEnum and multi-literal closed sets',
        },
        {
          code: "import { z } from 'zod'; z.object({ get chatId() { return chatIdSchema; }, runId() { return z.string(); } });",
          name: 'a getter returning a kind schema; a method is not a field',
        },
        {
          code: 'z.object({ componentIds: z.array(z.string()), agentId: z.string(), inputElementId: z.string() })',
          name: 'E not-ids, their plurals and DOM element ids',
        },
        { code: 'z.object({ [key]: z.string() })', name: 'a computed key' },
        {
          code: 'z.object({ projectId: z.string() })',
          filename: 'packages/agent-host/src/wire/commands.schema.test.ts',
          name: 'a test',
        },
        {
          code: 'z.object({ projectId: z.string() })',
          filename: 'scripts/src/check.ts',
          name: 'outside apps, libs and packages',
        },
        {
          code: 'z.object({ projectId: z.string() })',
          filename: 'apps/ui-e2e/src/fixtures.ts',
          name: 'an e2e project',
        },
        { code: 'z.object({ projectId: z.string() })', filename: 'libs/ids/src/id-schema.ts', name: 'the helper' },
        {
          code: 'z.object({ digest: z.custom((value) => true), sceneDigest: z.string() })',
          name: 'a digest is not an id name',
        },
        {
          code: 'z.object({ tool_call_id: toolCallIdSchema })',
          options: [{ snakeCase: true }],
          name: 'snake case, opted in, with a kind',
        },
        {
          code: 'const api = makeApi(); api.z.object({ projectId: api.z.string() });',
          name: 'N1 a `.z` member of a value that is not a namespace import is not Zod',
        },
        {
          code: "import v from './my-zod'; v.z.object({ projectId: v.z.string() });",
          name: 'N1 a default import is not a namespace import',
        },
      ]),
      invalid: inSource([
        ...[
          'z.number().transform(String)',
          'z.number().or(z.string())',
          'z.number().pipe(z.string())',
          'z.coerce.number().transform((n) => n.toString()).optional()',
          'z.array(z.number().or(z.string()))',
        ].map((schema) => ({
          code: `z.object({ runId: ${schema} })`,
          errors: [{ messageId: 'inlineId' }],
          name: `a number that may become text: ${schema}`,
        })),
        {
          code: 'z.object({ runId: absentIfRefused(z.string(), warn) })',
          errors: [{ messageId: 'inlineId' }],
          name: 'a stored field of no kind',
        },
        {
          code: 'z.object({ migrationId: z.string() })',
          filename: 'apps/libs/api-git-core/src/routing/routes.ts',
          errors: [{ messageId: 'inlineId' }],
          name: 'a field an entry covers in signatures only',
        },
        // Re-review MINOR D:
        {
          code: "import { z as zod } from 'zod'; const z = other; z.object({ projectId: z.string() });",
          errors: [{ messageId: 'inlineId' }],
          name: 'D z is Zod whatever binds it',
        },
        {
          code: "import { z } from './my-zod'; z.object({ projectId: z.string() });",
          errors: [{ messageId: 'inlineId' }],
          name: 'D z imported from another module',
        },
        {
          code: "import * as v from './my-zod'; v.z.object({ projectId: v.z.string() });",
          errors: [{ messageId: 'inlineId' }],
          name: 'F-f a namespace import of a local Zod wrapper',
        },
        {
          code: "import { z as base } from 'zod'; export const z = base;",
          errors: [{ messageId: 'zodReexport' }],
          name: 'F-f a wrapper that re-exports Zod through a const',
        },
        {
          code: "import * as zod from 'zod'; export { zod };",
          errors: [{ messageId: 'zodReexport' }],
          name: 'F-f a wrapper that re-exports an imported Zod namespace',
        },
        { code: "export * from 'zod';", errors: [{ messageId: 'zodReexport' }] },
        { code: "export { z as zz } from 'zod/v4';", errors: [{ messageId: 'zodReexport' }] },
        { code: "export * as zz from 'zod';", errors: [{ messageId: 'zodReexport' }] },
        {
          code: 'const fields = { hostId: identitySchema };',
          errors: [{ messageId: 'notAKind' }],
          name: 'D a schema-named value in a module that does not import zod',
        },
        // The review probes (packages/probe/src/field.ts):
        {
          code: "import { z } from 'zod'; const shape = { aId: z.string() }; export const s1 = z.object(shape);",
          errors: [{ messageId: 'inlineId' }],
          name: 'F1 a shape in a variable',
        },
        {
          code: "import { z } from 'zod'; const base = { aId: nonEmpty }; const nonEmpty = z.string().min(1); z.object({ ...base });",
          errors: [{ messageId: 'notAKind' }],
          name: 'F2 a spread shape whose field is a local zod const',
        },
        {
          code: "import { z as zod } from 'zod'; zod.object({ bId: zod.string() });",
          errors: [{ messageId: 'inlineId' }],
          name: 'F3 a renamed z',
        },
        {
          code: "import * as Z from 'zod'; Z.object({ cId: Z.string() });",
          errors: [{ messageId: 'inlineId' }],
          name: 'F4 a namespace import',
        },
        {
          code: "import * as zod from 'zod'; zod.z.object({ projectId: zod.z.string() });",
          errors: [{ messageId: 'inlineId' }],
          name: "F4 Zod's z reached through a namespace import of zod",
        },
        {
          code: "import { z, string } from 'zod'; z.object({ dId: string() });",
          errors: [{ messageId: 'inlineId' }],
          name: 'F5 a named function import',
        },
        {
          code: 'z.object({ projectId: z.string() })',
          filename: path.join(process.cwd(), 'packages/agent-host/src/wire/commands.schema.ts'),
          errors: [{ messageId: 'inlineId' }],
          name: 'an absolute path is read relative to the workspace root (its nx.json)',
        },
        { code: 'z.object({ eId: z.coerce.string() })', errors: [{ messageId: 'inlineId' }], name: 'F6 coerce' },
        {
          code: 'z.object({}).extend({ fId: z.string() })',
          errors: [{ messageId: 'inlineId' }],
          name: 'F7 extend on a call',
        },
        {
          code: 'Base.extend({ gId: z.string() })',
          errors: [{ messageId: 'inlineId' }],
          name: 'F8 extend on any receiver',
        },
        {
          code: 'other.safeExtend({ projectId: z.string() })',
          errors: [{ messageId: 'inlineId' }],
          name: 'safeExtend on a value whose name does not say schema',
        },
        {
          code: 'z.object({ get iId() { return z.string(); } })',
          errors: [{ messageId: 'inlineId' }],
          name: 'F10 a getter',
        },
        {
          code: 'z.object({ jId: z.string() } as const)',
          errors: [{ messageId: 'inlineId' }],
          name: 'F11 a shape with as const',
        },
        {
          code: 'z.object({ userID: z.string(), ID: z.string(), _id: z.string(), userIDs: z.array(z.string()) })',
          errors: [
            { messageId: 'inlineId' },
            { messageId: 'inlineId' },
            { messageId: 'inlineId' },
            { messageId: 'inlineId' },
          ],
          name: 'ID, IDs and _id spellings',
        },
        {
          code: "z.object({ rId: z.union([z.string(), z.literal('x')]), sId: z.literal('a').or(z.string()), tId: z.templateLiteral(['p_', z.string()]) })",
          errors: [{ messageId: 'inlineId' }, { messageId: 'inlineId' }, { messageId: 'inlineId' }],
          name: 'open unions and template literals are not closed sets',
        },
        {
          code: 'z.object({ runId: z.union([runIdSchema, z.string()]) })',
          errors: [{ messageId: 'inlineId' }],
          name: 'a union of a kind and open text',
        },
        {
          code: 'z.object({ runId: z.string().pipe(z.string().min(1)) })',
          errors: [{ messageId: 'inlineId' }],
          name: 'a pipe that ends in open text',
        },
        {
          code: "import { z } from 'zod'; const envelope = { runId: nonEmptyString }; const nonEmptyString = z.string().min(1);",
          errors: [{ messageId: 'notAKind' }],
          name: 'an envelope shape spread elsewhere (agent-host event-schema)',
        },
        {
          code: "import { z } from 'zod'; const request = { requestId: id }; const id = z.string();",
          errors: [{ messageId: 'notAKind' }],
          name: 'a field shape of a protocol (runtime-document-protocol)',
        },
        {
          code: "import { z } from 'zod'; const fields = { hostId: identitySchema };",
          errors: [{ messageId: 'notAKind' }],
          name: 'a schema-named reference outside a zod call',
        },
        {
          code: 'z.object({ projectId: z.string().regex(/^proj_/u).optional() })',
          errors: [{ messageId: 'inlineId' }],
        },
        { code: 'z.object({ executionId: z.uuid() })', errors: [{ messageId: 'inlineId' }] },
        { code: 'z.object({ machineId: identitySchema })', errors: [{ messageId: 'notAKind' }] },
        {
          code: 'z.object({ runId: textSchema.min(1) })',
          errors: [{ messageId: 'notAKind' }],
          name: 'a bounded schema that is not a kind',
        },
        {
          code: 'z.object({ messageId: messageIdSchema.max(64) })',
          errors: [{ messageId: 'notAKind' }],
          name: 'a bounded kind schema, which accepts less than its kind',
        },
        {
          code: 'z.object({ messageIds: z.array(messageIdSchema.max(64)) })',
          errors: [{ messageId: 'inlineId' }],
          name: 'an array of a bounded kind schema',
        },
        { code: 'requestSchema.extend({ jobId: z.string().min(1) })', errors: [{ messageId: 'inlineId' }] },
        { code: 'z.object({ id: z.string() })', errors: [{ messageId: 'inlineId' }] },
        // Beyond the blueprint's cases:
        {
          code: 'z.object({ projectId: z.string() })',
          errors: [
            {
              messageId: 'inlineId',
              data: {
                key: 'projectId',
                found: 'z.string()',
                advice: adviceFor({ name: 'projectId', kindName: 'ProjectId', file: source, as: 'schema' }),
              },
            },
          ],
          name: 'the message names the kind schema',
        },
        {
          code: 'z.strictObject({ chatIds: z.array(z.string()) })',
          errors: [
            {
              messageId: 'inlineId',
              data: {
                key: 'chatIds',
                found: 'z.array(z.string())',
                advice: adviceFor({ name: 'chatIds', kindName: 'ChatId', file: source, as: 'schema' }),
              },
            },
          ],
        },
        {
          code: "z.looseObject({ 'requestId': z.string().min(1).max(128) })",
          errors: [{ messageId: 'inlineId' }],
          name: 'a string key',
        },
        {
          code: 'z.object({ messageIds: z.array(z.string()).min(1) })',
          errors: [{ messageId: 'inlineId' }],
          name: 'a bounded array of text',
        },
        {
          code: 'other.extend({ projectId: z.string() })',
          errors: [{ messageId: 'inlineId' }],
          name: 'extend on any value',
        },
        { code: 'baseSchema.safeExtend({ runId: nonEmptyString.optional() })', errors: [{ messageId: 'notAKind' }] },
        { code: 'z.object({ accountId: billing.financialIdentitySchema })', errors: [{ messageId: 'notAKind' }] },
        { code: 'z.object({ hostID: z.string() })', errors: [{ messageId: 'inlineId' }], name: 'an ID suffix' },
        {
          code: 'z.object({ tool_call_id: z.string() })',
          options: [{ snakeCase: true }],
          errors: [{ messageId: 'inlineId' }],
          name: 'snake case, opted in',
        },
        {
          code: 'z.object({ ids: z.array(z.string()) })',
          errors: [
            {
              messageId: 'inlineId',
              data: {
                key: 'ids',
                found: 'z.array(z.string())',
                advice: adviceFor({ name: 'ids', kindName: undefined, file: source, as: 'schema' }),
              },
            },
          ],
        },
      ]),
    });
  });

  describe('reporting the exemptions', () => {
    beforeEach(() => {
      vi.stubEnv('TAU_ID_EXEMPTIONS', 'report');
    });
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it('names the part of the table that covers a field', () => {
      ruleTester.run('branded-id-field', brandedIdFieldRule, {
        valid: [],
        invalid: [
          {
            code: 'z.object({ executionId: z.string() })',
            filename: 'libs/sandbox/src/shell/provider.ts',
            errors: [{ message: '`executionId` is exempt as executionId in libs/sandbox/src/shell/ (field).' }],
          },
        ],
      });
    });
  });
});
