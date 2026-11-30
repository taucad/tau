import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { brandedIdFieldRule } from './branded-id-field.js';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
  },
});

const source = 'packages/agent-host/src/wire/commands.schema.ts';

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
        { code: '({ projectId: z.string() })', name: 'not a zod object' },
        // Beyond the blueprint's cases:
        {
          code: 'z.object({ digest: contentDigestSchema, source: sourceDigestSchema.nullable() })',
          name: 'digest kinds',
        },
        { code: 'z.object({ projectId: ids.projectIdSchema })', name: 'a namespaced kind schema' },
        { code: 'z.object({ chatIds: chatIdSchema.array().readonly().default([]) })', name: 'chained wrappers' },
        {
          code: "z.object({ mode: z.union([z.literal('a'), z.literal('b')]), paneId: z.union([z.literal('a'), z.enum(more)]) })",
          name: 'a union of closed sets',
        },
        { code: "z.object({ providerId: z.literal('openai').optional() })", name: 'a literal' },
        { code: 'z.object({ projectId: makeProjectIdField() })', name: 'an unknown factory call is not judged' },
        { code: 'other.extend({ projectId: z.string() })', name: 'extend on a value that is not a schema' },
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
      ]),
      invalid: inSource([
        {
          code: 'z.object({ projectId: z.string().regex(/^proj_/u).optional() })',
          errors: [{ messageId: 'inlineId' }],
        },
        { code: 'z.object({ executionId: z.uuid() })', errors: [{ messageId: 'inlineId' }] },
        { code: 'z.object({ machineId: identitySchema })', errors: [{ messageId: 'notAKind' }] },
        { code: 'requestSchema.extend({ jobId: z.string().min(1) })', errors: [{ messageId: 'inlineId' }] },
        { code: 'z.object({ id: z.string() })', errors: [{ messageId: 'inlineId' }] },
        // Beyond the blueprint's cases:
        {
          code: 'z.object({ projectId: z.string() })',
          errors: [
            {
              message:
                "`projectId` holds an id: use its kind's schema (`projectIdSchema` from the module that owns it) instead of `z.string()`.",
            },
          ],
          name: 'the message names the kind schema',
        },
        {
          code: 'z.strictObject({ chatIds: z.array(z.string()) })',
          errors: [
            {
              messageId: 'inlineId',
              data: { key: 'chatIds', found: 'z.array(z.string())', suggestion: '`chatIdSchema`' },
            },
          ],
        },
        {
          code: "z.looseObject({ 'requestId': z.string().min(1).max(128) })",
          errors: [{ messageId: 'inlineId' }],
          name: 'a string key',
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
            { messageId: 'inlineId', data: { key: 'ids', found: 'z.array(z.string())', suggestion: 'the one' } },
          ],
        },
      ]),
    });
  });
});
