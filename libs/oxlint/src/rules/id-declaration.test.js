import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { idDeclarationRule } from './id-declaration.js';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
  },
});

/** A module that declares `ProjectId`. */
const owner = 'packages/core/project/src/project-id.ts';
/** A module that imports it. */
const other = 'packages/runtime/src/client/runtime-client.ts';
const test = 'packages/runtime/src/client/runtime-client.test.ts';
const helper = 'libs/ids/src/id-schema.ts';

describe('id-declaration', () => {
  it('allows id kinds to be declared only through the @taucad/ids helper', () => {
    ruleTester.run('id-declaration', idDeclarationRule, {
      valid: [
        {
          code: "export type ProjectId = Id<'ProjectId'>; export const projectIdSchema: IdSchema<ProjectId> = idSchema(f);",
          filename: owner,
        },
        // oxlint-disable-next-line no-template-curly-in-string -- TypeScript source holding a template literal type
        { code: "export type ContentDigest = Id<'ContentDigest', `sha256:${string}`>;", filename: owner },
        { code: 'export const format = (s) => s.brand();', filename: 'libs/ids/src/id-schema.ts' },
        { code: 'export type PaneId = (typeof paneIds)[number];', filename: owner },
        { code: 'export const paneIdSchema = z.enum(paneIds);', filename: owner },
        { code: 'const projectId = projectIdSchema.parse(value);', filename: test },
        // Beyond the blueprint's cases:
        {
          code: "import type { Id, IdSchema } from '@taucad/ids'; import { idSchema } from '@taucad/ids'; export type ProjectId = Id<'ProjectId'>; const migrated: IdSchema<ProjectId> = idSchema(f);",
          filename: owner,
          name: 'a module-private schema of a kind declared here',
        },
        {
          code: 'export const routeIdSchema = workingCopyIdSchema.optional();',
          filename: owner,
          name: 'a wrapped kind schema',
        },
        {
          code: 'export const projectIdsSchema = z.array(projectIdSchema);',
          filename: owner,
          name: 'an array of a kind',
        },
        { code: 'export const chatIdSchema = wire.chatIdSchema;', filename: owner, name: 'a re-bound kind schema' },
        {
          code: "export const modeIdSchema = z.union([z.literal('a'), z.literal('b')]);",
          filename: owner,
          name: 'a union of literals',
        },
        { code: "export type MobilePanelId = 'chat' | 'files';", filename: owner, name: 'a literal union' },
        { code: 'export type KernelId = keyof typeof kernels;', filename: owner, name: 'keyof typeof' },
        { code: "export type BuiltinId = Extract<KernelId, 'replicad'>;", filename: owner, name: 'Extract' },
        { code: 'export type ProjectName = string;', filename: owner, name: 'not named like a kind' },
        { code: 'const id = value as ProjectName;', filename: other, name: 'a cast to a type that is not a kind' },
        { code: 'const id = value as const;', filename: other },
        {
          code: "import type { Id } from './graph'; type Mine = Id<'Node'>;",
          filename: other,
          name: "a type named Id that is not the helper's",
        },
        {
          code: "import { idSchema } from './local'; const s = idSchema(x);",
          filename: other,
          name: 'another idSchema',
        },
        {
          code: 'export type Descriptor<Id extends string> = { id: Id; of: Wrapper<Id> }; export type Of<Id extends string> = Map<Id, Id>;',
          filename: other,
          name: 'a type parameter named Id',
        },
        {
          code: 'type Id = Picked<T>; const x = value as Id;',
          filename: test,
          name: 'a cast to a local alias named Id',
        },
        { code: 'const s = z.string().brand();', filename: test, name: 'only the cast clause applies to tests' },
        {
          code: 'const id = value as ProjectId;',
          filename: 'scripts/src/x.ts',
          name: 'outside apps, libs and packages',
        },
        { code: 'const id = value as ProjectId;', filename: 'packages/runtime/src/generated/x.ts', name: 'generated' },
        { code: 'const id = value as ProjectId;', filename: helper, name: 'the helper itself' },
      ],
      invalid: [
        {
          code: "const s = z.string().brand<'ProjectId'>();",
          filename: owner,
          errors: [{ messageId: 'brandOutsideHelper' }],
        },
        { code: 'const id = value as ProjectId;', filename: owner, errors: [{ messageId: 'castToId' }] },
        { code: "const id = 'p1' as unknown as ProjectId;", filename: test, errors: [{ messageId: 'castToId' }] },
        { code: "type Mine = Id<'ProjectId'>;", filename: owner, errors: [{ messageId: 'aliasShape' }] },
        {
          code: 'export const s: IdSchema<ProjectId> = idSchema(z.string());',
          filename: other,
          errors: [{ messageId: 'schemaShape' }],
        },
        { code: 'const s = idSchema(z.string());', filename: owner, errors: [{ messageId: 'schemaShape' }] },
        {
          code: 'export const projectIdSchema = z.string().regex(/^proj_/u);',
          filename: owner,
          errors: [{ messageId: 'kindName' }],
        },
        { code: 'export type MachineProfileId = string;', filename: owner, errors: [{ messageId: 'kindName' }] },
        // Beyond the blueprint's cases:
        {
          code: 'const id = <ChatId>value;',
          filename: 'packages/runtime/src/client/x.ts',
          errors: [{ messageId: 'castToId' }],
        },
        { code: 'const ids = values as readonly ChatId[];', filename: other, errors: [{ messageId: 'castToId' }] },
        { code: 'const digest = value as cache.ContentDigest;', filename: other, errors: [{ messageId: 'castToId' }] },
        {
          code: "export type Thing = Id<'Thing'>; const t = value as Thing;",
          filename: owner,
          errors: [{ messageId: 'castToId' }],
          name: 'a cast to a kind declared here whose name does not say so',
        },
        {
          code: "export type FooId = Id<'BarId'>;",
          filename: owner,
          errors: [{ messageId: 'aliasShape' }],
          name: 'the brand differs',
        },
        {
          code: "export type ProjectId = Id<'ProjectId'> | undefined;",
          filename: owner,
          errors: [{ messageId: 'kindName' }, { messageId: 'aliasShape' }],
          name: 'not the whole right-hand side',
        },
        {
          code: "export const f = <T extends Id<'X'>>(t: T) => t;",
          filename: owner,
          errors: [{ messageId: 'aliasShape' }],
        },
        {
          code: 'export let projectIdSchema: IdSchema<ProjectId> = idSchema(f); export type ProjectId = Id<"ProjectId">;',
          filename: owner,
          errors: [{ messageId: 'schemaShape' }],
          name: 'a let',
        },
        {
          code: "export type ProjectId = Id<'ProjectId'>; export const projectIdSchema: IdSchema<ProjectId> = idSchema(f).describe('x');",
          filename: owner,
          errors: [{ messageId: 'kindName' }, { messageId: 'schemaShape' }],
          name: 'a wrapped idSchema call',
        },
        {
          code: 'export const contentDigestSchema = z.custom((v) => true);',
          filename: owner,
          errors: [{ messageId: 'kindName' }],
        },
        {
          code: 'export const projectIdSchema = identitySchema;',
          filename: owner,
          errors: [{ messageId: 'kindName' }],
        },
        {
          code: 'declare const brand: unique symbol; export type RevisionId = string & { readonly [brand]: true };',
          filename: owner,
          errors: [{ messageId: 'kindName' }],
          name: 'a hand-written brand',
        },
        // oxlint-disable-next-line no-template-curly-in-string -- TypeScript source holding a template literal type
        { code: 'export type SceneDigest = `sha256:${string}`;', filename: owner, errors: [{ messageId: 'kindName' }] },
        { code: 'z.string().brand();', filename: 'apps/ui/app/x.ts', errors: [{ messageId: 'brandOutsideHelper' }] },
      ],
    });
  });
});
