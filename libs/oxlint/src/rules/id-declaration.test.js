import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { parseAdviceFor } from '../utils/id-kinds.utils.js';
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

/*
 * Known gaps, deferred from the ID1 review; recorded with F-f in the program handoff (Tau Brain,
 * `research/artifacts/project-library-fast-path/handoff/resume.md` § 3):
 * - m2: a cast to a local type alias that holds a kind (`type P = ProjectId; raw as P`) is not seen.
 * - m3: only the direct generic forge (`<T>(x): T => x as T`) is refused; one through a helper, an overload or a
 *   wider parameter type is not.
 * - N7: a 40-hex git object id format has no helper format yet; it lands with ID3.
 */

describe('id-declaration', () => {
  it('allows id kinds to be declared only through the @taucad/ids helper', () => {
    ruleTester.run('id-declaration', idDeclarationRule, {
      valid: [
        {
          // The blueprint's case wrote `idSchema(f)`; a kind schema's format is now a format call or a same-file const.
          code: "export type ProjectId = Id<'ProjectId'>; export const projectIdSchema: IdSchema<ProjectId> = idSchema(prefixedIdFormat({ prefix: idPrefix.project, noun: 'project id' }));",
          filename: owner,
        },
        // oxlint-disable-next-line no-template-curly-in-string -- TypeScript source holding a template literal type
        { code: "export type ContentDigest = Id<'ContentDigest', `sha256:${string}`>;", filename: owner },
        { code: 'export const format = (s) => s.brand();', filename: 'libs/ids/src/id-schema.ts' },
        { code: 'export type PaneId = (typeof paneIds)[number];', filename: owner },
        { code: 'export const paneIdSchema = z.enum(paneIds);', filename: owner },
        { code: 'const projectId = projectIdSchema.parse(value);', filename: test },
        {
          code: 'const [chat, setChat] = useState<ChatId>(); const last = useRef<RunId | undefined>(undefined); const Chat = React.createContext<ChatId | undefined>(undefined);',
          filename: other,
          name: 'React state that holds a kind',
        },
        {
          code: 'const kernel = enumParameter<KernelId>(values); const labels = {} as Record<KernelId, string>;',
          filename: other,
          name: 'a closed set as a type argument, or as the keys of a record',
        },
        {
          code: "import { z } from 'zod'; export type StoredRunId = RunId | LegacyRunId; export const storedRunIdSchema: z.ZodType<StoredRunId, string> = z.union([runIdSchema, legacyRunIdSchema]);",
          filename: owner,
          name: 'a stored kind: a union of a kind and its legacy kind',
        },
        // Beyond the blueprint's cases:
        {
          code: "import type { Id, IdSchema } from '@taucad/ids'; import { idSchema } from '@taucad/ids'; export type ProjectId = Id<'ProjectId'>; const format = opaqueIdFormat({ noun: 'key', maxLength: 64 }); const migrated: IdSchema<ProjectId> = idSchema(format);",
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
        {
          code: 'export const projectIdsSchema = z.array(projectIdSchema).min(1).optional();',
          filename: owner,
          name: 'a bounded array of a kind',
        },
        { code: 'export const chatIdSchema = wire.chatIdSchema;', filename: owner, name: 'a re-bound kind schema' },
        {
          code: "export const modeIdSchema = z.union([z.literal('a'), z.literal('b')]);",
          filename: owner,
          name: 'a union of literals',
        },
        {
          code: 'export const leasedRunIdSchema = z.union([runIdSchema, legacyRunIdSchema]);',
          filename: owner,
          name: 'a union of kinds',
        },
        { code: "export type MobilePanelId = 'chat' | 'files';", filename: owner, name: 'a literal union' },
        { code: 'export type KernelId = keyof typeof kernels;', filename: owner, name: 'keyof typeof' },
        { code: "export type BuiltinId = Extract<KernelId, 'replicad'>;", filename: owner, name: 'Extract' },
        // Kind-named types that cannot be a string are not kinds (review MAJOR 3):
        { code: "export type WithoutId<T> = T extends unknown ? Omit<T, 'id'> : never;", filename: owner },
        { code: 'type CapabilityWithId = { readonly id: string };', filename: owner },
        { code: 'export type FileWithDigest = Readonly<{ data: Uint8Array; sha256: string }>;', filename: owner },
        { code: 'export type KeptJobId = { current: Readonly<{ key: string }> | undefined };', filename: owner },
        {
          code: 'export type TransportId<F extends Callable> = ReturnType<F> extends Plugin<infer Id> ? Id : never;',
          filename: owner,
        },
        { code: 'type FilterDefaultKernelId<T> = string extends T ? never : T;', filename: owner },
        { code: 'export type RowId = KernelId;', filename: owner, name: 'a rename of another type' },
        { code: 'export type PickId = Pick<Row, "id">;', filename: owner },
        { code: 'export type HandlerId = (id: string) => void;', filename: owner, name: 'a function type' },
        { code: 'export type PairId = [string, string];', filename: owner, name: 'a tuple' },
        { code: 'export type MapId = { [K in Keys]: string };', filename: owner, name: 'a mapped type' },
        { code: 'export type ValueId = (typeof kernels)[keyof typeof kernels];', filename: owner },
        { code: "export type KernelId = (typeof kernelConfigurations)[number]['id'];", filename: owner },
        { code: "export type NarrowId = Exclude<'a' | 'b', 'b'>;", filename: owner },
        { code: 'export interface RowWithId { id: ProjectId }', filename: owner, name: 'an interface with members' },
        {
          code: "import { z } from 'zod'; export const parse = (value: unknown): ProjectId => projectIdSchema.parse(value);",
          filename: owner,
          name: 'a parse',
        },
        {
          code: "import { projectIdSchema } from './project-id'; export { projectIdSchema };",
          filename: other,
          name: 'an unrenamed import and re-export',
        },
        { code: 'export type ProjectName = string;', filename: owner, name: 'not named like a kind' },
        { code: 'const id = value as ProjectName;', filename: other, name: 'a cast to a type that is not a kind' },
        { code: 'const id = value as const;', filename: other },
        {
          code: "export { idPrefix, generatePrefixedId, randomUuid } from '@taucad/ids';",
          filename: 'libs/utils/src/id.utils.ts',
          name: 'A re-exporting the table and mints',
        },
        {
          code: "import { idSchema } from '@taucad/ids'; const x = { idSchema: 1 }; y.idSchema;",
          filename: owner,
          name: 'A a key and a member named idSchema',
        },
        {
          code: "export type DigestId = Id<'DigestId'>; export const digestIdSchema: IdSchema<DigestId> = idSchema(sha256DigestFormat({ noun: 'digest' }));",
          filename: owner,
          name: 'G a digest format',
        },
        {
          code: 'export function g(x: string): ProjectId; export function g(x: string): ProjectId { return projectIdSchema.parse(x); }',
          filename: owner,
          name: 'B an overload whose implementation returns the kind too',
        },
        { code: 'export const a = value as unknown;', filename: owner, name: 'B widening to unknown' },
        {
          code: "export type PaneId = 'a' | 'b'; export const isPaneId = (x: string): x is PaneId => x === 'a';",
          filename: owner,
          name: 'a guard to a closed set declared in this module',
        },
        {
          code: 'export const kernelIds = ["a"] as const; export type KernelId = (typeof kernelIds)[number]; export const isKernelId = (x: string): x is KernelId => true;',
          filename: owner,
          name: 'a guard to a closed set read off a value in this module',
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
          code: "const p: ProjectId = 'x' as never;",
          filename: test,
          errors: [{ messageId: 'castToId' }],
          name: 'as never into a kind in a test',
        },
        // Re-review MAJOR A: the helper re-exported or passed around.
        {
          code: "export * from '@taucad/ids';",
          filename: 'libs/utils/src/x.ts',
          errors: [{ messageId: 'helperExport' }],
        },
        {
          code: "export { idSchema, Id, idPrefix } from '@taucad/ids';",
          filename: 'libs/utils/src/x.ts',
          errors: [{ messageId: 'helperExport' }, { messageId: 'helperExport' }],
        },
        {
          code: "import { idSchema } from '@taucad/ids'; export { idSchema };",
          filename: owner,
          errors: [{ messageId: 'helperValue' }],
        },
        {
          code: "import { idSchema } from '@taucad/ids'; const make = idSchema; register(idSchema);",
          filename: owner,
          errors: [{ messageId: 'helperValue' }, { messageId: 'helperValue' }],
        },
        {
          code: "import type { Id } from './graph'; type Mine = Id<'Node'>;",
          filename: other,
          errors: [{ messageId: 'helperImport' }],
          name: 'A a type named Id from another module',
        },
        {
          code: "import { idSchema } from './local'; const s = idSchema(x);",
          filename: other,
          errors: [{ messageId: 'helperImport' }],
          name: 'A an idSchema from another module',
        },
        // Re-review MAJOR B: forging without a visible cast.
        {
          code: 'export function f(x: string): ProjectId; export function f(x: string): string { return x; }',
          filename: owner,
          errors: [{ messageId: 'overloadToId' }],
          name: 'B an overload returning a kind its implementation does not',
        },
        {
          code: 'export class C { make(x: string): ChatId; make(x: string): string { return x; } }',
          filename: owner,
          errors: [{ messageId: 'overloadToId' }],
          name: 'B a method overload',
        },
        {
          code: 'export const f = (): ProjectId => value as never; ids.push(raw as any); target = raw as never; rows.map((r) => r.id as never);',
          filename: owner,
          errors: [
            { messageId: 'erasedCast' },
            { messageId: 'erasedCast' },
            { messageId: 'erasedCast' },
            { messageId: 'erasedCast' },
          ],
          name: 'B as never and as any outside a double cast',
        },
        {
          code: "export const p = 'x' as unknown as ProjectId;",
          filename: owner,
          errors: [{ messageId: 'castToId' }],
          name: 'B a double cast reports once, at the kind',
        },
        {
          code: 'export const p = cast<ProjectId>(raw); const s = hold<ChatId[]>(); export const q = new Thing<RunId>();',
          filename: owner,
          errors: [{ messageId: 'typeArgumentToId' }, { messageId: 'typeArgumentToId' }],
          name: 'B type arguments holding a kind on any callee',
        },
        {
          code: 'declare const p: ProjectId; declare function mint(): ChatId;',
          filename: owner,
          errors: [{ messageId: 'declaredKind' }, { messageId: 'declaredKind' }],
          name: 'B ambient declarations of a kind',
        },
        // Closed-set guards: only a closed set declared here is exempt.
        {
          code: "import type { KernelId } from './kernels'; export const isKernelId = (x: string): x is KernelId => true;",
          filename: owner,
          errors: [{ messageId: 'guardToSet', data: { type: 'KernelId', name: 'KernelId' } }],
          name: 'a guard to a closed set, which says how to narrow to one',
        },
        {
          code: "export type PaneId = 'a' | 'b'; export const p = 'a' as PaneId;",
          filename: owner,
          errors: [{ messageId: 'castToSet', data: { type: 'PaneId', name: 'PaneId' } }],
          name: 'a cast to a local closed set',
        },
        {
          code: 'const pane = raw as (readonly PaneId[]) | undefined;',
          filename: owner,
          errors: [{ messageId: 'castToSet' }],
          name: 'a cast to values of a closed set',
        },
        {
          code: 'const run = raw as RunId;',
          filename: owner,
          errors: [{ messageId: 'castToId', data: { type: 'RunId', advice: parseAdviceFor('RunId', owner, false) } }],
          name: 'a cast to a kind, which names the schema to parse with',
        },
        {
          code: "import type { ChatId as MyChatId } from '@taucad/project-core/chat-id'; const a = raw as MyChatId; const b = raw as { id: MyChatId }; const c = raw as Map<string, MyChatId>; export const d = cast<MyChatId>(raw); export const e = (x: object): x is { id: MyChatId } => true;",
          filename: owner,
          errors: [
            {
              messageId: 'castToId',
              data: { type: 'MyChatId', advice: parseAdviceFor('ChatId', owner, false) },
            },
            { messageId: 'castToId' },
            { messageId: 'castToId' },
            { messageId: 'typeArgumentToId' },
            { messageId: 'guardToId' },
          ],
          name: 'a kind imported under another name, bare, nested and as a type argument',
        },
        {
          code: "import type { ChatId as Key } from '@taucad/project-core/chat-id'; const a = raw as Key;",
          filename: owner,
          errors: [{ messageId: 'castToId' }],
          name: 'a kind imported under a name that says nothing',
        },
        {
          code: "import type { ChatIds } from './chats'; type OpenRunIds = readonly RunId[]; const a = raw as { ids: ChatIds }; const b = raw as { ids: OpenRunIds };",
          filename: owner,
          errors: [{ messageId: 'castToId' }, { messageId: 'castToId' }],
          name: 'a list of a kind, imported or an alias of this file',
        },
        {
          code: 'const run = raw as RunId;',
          filename: test,
          errors: [{ messageId: 'castToId', data: { type: 'RunId', advice: parseAdviceFor('RunId', test, true) } }],
          name: 'a cast in a test, which names exampleId',
        },
        {
          code: "import { z } from 'zod'; export const storedRunIdSchema: z.ZodType<StoredRunId, string> = z.union([runIdSchema, z.string()]);",
          filename: owner,
          errors: [{ messageId: 'kindName' }, { messageId: 'zodKind' }],
          name: 'a stored kind whose union holds a plain string',
        },
        // Re-review MINOR G: a kind schema's format.
        {
          code: "export type P = Id<'P'>; export const pIdSchema: IdSchema<P> = idSchema(z.string());",
          filename: owner,
          errors: [{ messageId: 'schemaShape' }],
          name: 'G a format that is not one of the helper formats',
        },
        {
          code: "import { fmt } from './formats'; export type P = Id<'P'>; export const pIdSchema: IdSchema<P> = idSchema(fmt);",
          filename: owner,
          errors: [{ messageId: 'schemaShape' }],
          name: 'G a format imported from another module',
        },
        // The review probes (packages/probe/src/decl.ts):
        {
          code: "export type ProjectId = Id<'ProjectId'>; type Alias = ProjectId; export const a1: IdSchema<Alias> = idSchema(z.string());",
          filename: owner,
          errors: [{ messageId: 'schemaShape' }],
          name: 'D1 an alias of a kind passed to IdSchema',
        },
        {
          code: "import { idSchema as mk } from '@taucad/ids'; export const a2 = mk(z.string());",
          filename: owner,
          errors: [{ messageId: 'helperImport' }],
          name: 'D2 a renamed idSchema',
        },
        {
          code: "import * as ids from '@taucad/ids'; export const a3 = ids.idSchema(z.string()); export type Fake = ids.Id<'Fake'>;",
          filename: owner,
          errors: [{ messageId: 'helperImport' }, { messageId: 'aliasShape' }],
          name: 'D3 and D4 a namespace import of the helper',
        },
        {
          code: 'export const a5 = z.custom<ProjectId>((v) => typeof v === "string");',
          filename: owner,
          errors: [{ messageId: 'zodKind' }],
          name: 'D5 z.custom of a kind',
        },
        {
          code: 'export const digest = z.custom<ContentDigest>((v) => true);',
          filename: other,
          errors: [{ messageId: 'zodKind' }],
          name: 'z.custom of a digest (runtime node-machine-operations)',
        },
        {
          code: 'export const s: z.ZodType<ProjectId> = make();',
          filename: owner,
          errors: [{ messageId: 'zodKind' }],
          name: 'a Zod schema type of a kind',
        },
        {
          code: 'export const a6 = z.string() as unknown as IdSchema<ProjectId>;',
          filename: owner,
          errors: [{ messageId: 'castToId' }],
          name: 'D6 a cast to IdSchema',
        },
        {
          code: "export const a7 = 'x' as ProjectId | undefined;",
          filename: owner,
          errors: [{ messageId: 'castToId' }],
          name: 'D7 a union',
        },
        {
          code: "export const a8 = ['x'] as Array<ProjectId>;",
          filename: owner,
          errors: [{ messageId: 'castToId' }],
          name: 'D8 Array',
        },
        {
          code: "export const a9 = 'x' as Id<'ProjectId'>;",
          filename: owner,
          errors: [{ messageId: 'castToId' }, { messageId: 'aliasShape' }],
          name: 'D9 a cast to Id',
        },
        {
          code: "export const a10 = 'x' as z.infer<typeof projectIdSchema>;",
          filename: owner,
          errors: [{ messageId: 'castToId' }],
          name: "D10 a cast to a kind schema's output",
        },
        {
          code: 'export function isP(x: string): x is ProjectId { return true; }',
          filename: owner,
          errors: [{ messageId: 'guardToId' }],
          name: 'D11 a type predicate',
        },
        {
          code: 'export function assertP(x: string): asserts x is ChatId {}',
          filename: owner,
          errors: [{ messageId: 'guardToId' }],
          name: 'an assertion signature',
        },
        { code: "export const a12 = 'x' as never as ProjectId;", filename: owner, errors: [{ messageId: 'castToId' }] },
        {
          code: "export const a13 = s['brand']();",
          filename: owner,
          errors: [{ messageId: 'brandOutsideHelper' }],
          name: 'D13 computed brand',
        },
        {
          code: "export type ChatId = Exclude<string, ''>;",
          filename: owner,
          errors: [{ messageId: 'kindName' }],
          name: 'D14 Exclude of string',
        },
        {
          code: "export type RowId = Row['id'];",
          filename: owner,
          errors: [{ messageId: 'kindName' }],
          name: 'D15 an indexed access',
        },
        {
          code: 'export type KeyId = keyof Record<string, 1>;',
          filename: owner,
          errors: [{ messageId: 'kindName' }],
          name: 'D16 keyof',
        },
        {
          code: 'export const fooIdSchema = { parse: (s) => s };',
          filename: owner,
          errors: [{ messageId: 'kindName' }],
        },
        {
          code: 'const { barIdSchema } = { barIdSchema: z.string() };',
          filename: owner,
          errors: [{ messageId: 'kindName' }],
          name: 'D17 a destructured binding',
        },
        {
          code: 'const stringSchema = z.string(); export { stringSchema as bazIdSchema };',
          filename: owner,
          errors: [{ messageId: 'kindName' }],
          name: 'D18 an export rename',
        },
        {
          code: 'export interface QuxId {}',
          filename: owner,
          errors: [{ messageId: 'kindName' }],
          name: 'D19 an empty interface',
        },
        { code: 'export interface StrId extends String {}', filename: owner, errors: [{ messageId: 'kindName' }] },
        { code: "export const a20 = <ProjectId>'x';", filename: owner, errors: [{ messageId: 'castToId' }] },
        {
          code: "import { nonEmptyStringSchema as projectIdSchema } from './other';",
          filename: owner,
          errors: [{ messageId: 'kindName' }],
          name: 'F9 an import renamed to a kind schema name',
        },
        {
          code: "export const p: ProjectId = 'x' as never;",
          filename: owner,
          errors: [{ messageId: 'erasedCast' }],
          name: 'as never initialising a kind',
        },
        {
          code: 'export const s = values as Set<ProjectId>; export const m = values as Record<string, ChatId>; export const o = value as { id: RunId };',
          filename: owner,
          errors: [{ messageId: 'castToId' }, { messageId: 'castToId' }, { messageId: 'castToId' }],
          name: 'Set, Record and object types of kinds',
        },
        {
          // oxlint-disable-next-line no-template-curly-in-string -- TypeScript source holding a template literal type
          code: 'export type MachineTypeId = `${string}.${string}`;',
          filename: owner,
          errors: [{ messageId: 'kindName' }],
        },
        {
          code: "export type TauAgentHostId = 'origin' | 'desktop' | (string & {});",
          filename: owner,
          errors: [{ messageId: 'kindName' }],
        },
        {
          code: 'type TransportId<T> = T extends Plugin<infer Id> ? Id : string;',
          filename: owner,
          errors: [{ messageId: 'kindName' }],
          name: 'a conditional with a string branch',
        },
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
          errors: [{ messageId: 'aliasShape' }],
          name: 'not the whole right-hand side',
        },
        {
          code: "export const f = <T extends Id<'X'>>(t: T) => t;",
          filename: owner,
          errors: [{ messageId: 'aliasShape' }],
        },
        {
          code: 'export let projectIdSchema: IdSchema<ProjectId> = idSchema(opaqueIdFormat({ noun: "p", maxLength: 9 })); export type ProjectId = Id<"ProjectId">;',
          filename: owner,
          errors: [{ messageId: 'schemaShape' }],
          name: 'a let',
        },
        {
          code: "export type ProjectId = Id<'ProjectId'>; export const projectIdSchema: IdSchema<ProjectId> = idSchema(opaqueIdFormat({ noun: 'p', maxLength: 9 })).describe('x');",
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
          code: 'export const shortMessageIdSchema = messageIdSchema.max(64);',
          filename: owner,
          errors: [{ messageId: 'kindName' }],
          name: 'a bounded kind schema, which accepts less than its kind',
        },
        {
          code: 'export const storedMessageIdSchema = absentIfRefused(messageIdSchema.max(64), warn);',
          filename: owner,
          errors: [{ messageId: 'kindName' }],
          name: 'a bounded kind schema inside the stored-read helper',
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
  it('refuses the forges ID0 did not see: a generic identity cast, and brands and unshaped kind schemas in tests', () => {
    ruleTester.run('id-declaration', idDeclarationRule, {
      valid: [
        {
          code: 'export const parse = <T,>(text: string): T => JSON.parse(text) as T;',
          filename: other,
          name: 'a generic cast of a computed value, not of a parameter',
        },
        { code: "const projectId = projectIdSchema.parse('proj_a');", filename: test },
        {
          code: "import type { Id, IdSchema } from '@taucad/ids'; import { idSchema } from '@taucad/ids'; export type ProjectId = Id<'ProjectId'>; export const projectIdSchema: IdSchema<ProjectId> = idSchema(prefixedIdFormat({ prefix: idPrefix.project, noun: 'project id' }).describe('The project.'));",
          filename: owner,
          name: 'a described format',
        },
        {
          code: "import type { Id, IdSchema } from '@taucad/ids'; import { idSchema } from '@taucad/ids'; export type ProjectId = Id<'ProjectId'>; export const projectIdSchema: IdSchema<ProjectId> = idSchema(opaqueIdFormat({ noun: 'p', maxLength: 9 }).meta({ title: 'Project' }));",
          filename: owner,
          name: 'a format with metadata',
        },
        {
          code: "import type { Id, IdSchema } from '@taucad/ids'; import { idSchema } from '@taucad/ids'; export type ProjectId = Id<'ProjectId'>; const format = prefixedIdFormat({ prefix: idPrefix.project, noun: 'project id' }).describe('The project.'); export const projectIdSchema: IdSchema<ProjectId> = idSchema(format);",
          filename: owner,
          name: 'N2 a const holding a described format',
        },
        {
          code: "import type { Id, IdSchema } from '@taucad/ids'; import { idSchema } from '@taucad/ids'; export type RevisionId = Id<'RevisionId'>; export const revisionIdSchema: IdSchema<RevisionId> = idSchema(opaqueIdFormat({ noun: 'revision id', maxLength: 256 }).regex(/^[a-z]/u, 'starts with a letter'));",
          filename: owner,
          name: 'a format narrowed by one more pattern',
        },
        {
          code: "import type { Id, IdSchema } from '@taucad/ids'; import { idSchema } from '@taucad/ids'; export type BranchName = Id<'BranchName'>; export const branchNameSchema: IdSchema<BranchName> = idSchema(opaqueIdFormat({ noun: 'branch', maxLength: 9, alphabet: 'any' }).refine((value) => !value.startsWith('-')));",
          filename: owner,
          name: 'a format narrowed by a refinement',
        },
        {
          code: "import type { Id, IdSchema } from '@taucad/ids'; import { idSchema } from '@taucad/ids'; export type GitObjectId = Id<'GitObjectId'>; export const gitObjectIdSchema: IdSchema<GitObjectId> = idSchema(gitObjectIdFormat({ noun: 'git object id' }));",
          filename: owner,
          name: 'the git object id format',
        },
      ],
      invalid: [
        {
          code: 'export const forge = <T,>(value: string): T => value as T;',
          filename: other,
          errors: [{ messageId: 'genericForge' }],
          name: 'a generic identity cast, an arrow',
        },
        {
          code: 'export function forge<T>(value: unknown): T { return value as unknown as T; }',
          filename: other,
          errors: [{ messageId: 'genericForge' }],
          name: 'a generic identity cast through unknown, a function',
        },
        {
          code: 'const forge = <T,>(value: string) => <T>value;',
          filename: test,
          errors: [{ messageId: 'genericForge' }],
          name: 'a generic identity cast in a test',
        },
        {
          code: "const schema = z.string().brand<'ProjectId'>();",
          filename: test,
          errors: [{ messageId: 'brandOutsideHelper' }],
          name: '.brand() in a test',
        },
        {
          code: "import { idSchema } from '@taucad/ids'; const schema = idSchema(z.string());",
          filename: test,
          errors: [{ messageId: 'schemaShape' }],
          name: 'an unshaped idSchema call in a test',
        },
        {
          code: "import type { Id, IdSchema } from '@taucad/ids'; import { idSchema } from '@taucad/ids'; export type ProjectId = Id<'ProjectId'>; export const projectIdSchema: IdSchema<ProjectId> = idSchema(opaqueIdFormat({ noun: 'p', maxLength: 9 }).transform((value) => value.trim()));",
          filename: owner,
          errors: [{ messageId: 'schemaShape' }],
          name: 'a format changed by a transform, which is no longer a format',
        },
        {
          code: "import type { Id, IdSchema } from '@taucad/ids'; import { idSchema } from '@taucad/ids'; export type ProjectId = Id<'ProjectId'>; export const projectIdSchema: IdSchema<ProjectId> = idSchema(opaqueIdFormat({ noun: 'p', maxLength: 9 }).transform((value) => value.trim()).refine((value) => value !== 'p'));",
          filename: owner,
          errors: [{ messageId: 'schemaShape' }],
          name: 'a refinement over a transformed format, which narrows no format',
        },
        {
          code: "import type { Id, IdSchema } from '@taucad/ids'; import { idSchema } from '@taucad/ids'; export type ProjectId = Id<'ProjectId'>; export const projectIdSchema: IdSchema<ProjectId> = idSchema(z.string().regex(/^p/u));",
          filename: owner,
          errors: [{ messageId: 'schemaShape' }],
          name: 'a narrowed string that starts from no format',
        },
      ],
    });
  });
});
