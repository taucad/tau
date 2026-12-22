import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkIdKinds,
  findProblems,
  isScanned,
  kindModuleProblems,
  kindsOf,
  prefixTablePath,
  readPrefixTable,
} from '#check-id-kinds.js';

const table = `
export const idPrefix = {
  /** A project. */
  project: 'proj',
  workingCopy: 'wc',
  chat: 'chat',
} as const satisfies Record<string, string>;
`;

const projectOwner = `
import { idPrefix, idSchema, prefixedIdFormat, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

export type ProjectId = Id<'ProjectId'>;
export const projectIdSchema: IdSchema<ProjectId> = idSchema(prefixedIdFormat({ prefix: idPrefix.project, noun: 'project id' }));
export type WorkingCopyId = Id<'WorkingCopyId'>;
export const workingCopyIdSchema: IdSchema<WorkingCopyId> = idSchema(prefixedIdFormat({ prefix: idPrefix.workingCopy, noun: 'working copy' }));
// A module-private schema of the same kind does not conflict with its exported one.
const workingCopyIdPrivateSchema: IdSchema<WorkingCopyId> = idSchema(prefixedIdFormat({ prefix: idPrefix.workingCopy, noun: 'key' }));
export type StripeAccountId = Id<'StripeAccountId'>;
export const stripeAccountIdSchema: IdSchema<StripeAccountId> = idSchema(opaqueIdFormat({ noun: 'Stripe account id', maxLength: 255 }));
`;

describe('readPrefixTable', () => {
  it('should read each entry of the idPrefix object literal', () => {
    expect([...readPrefixTable(table)]).toEqual([
      ['project', 'proj'],
      ['workingCopy', 'wc'],
      ['chat', 'chat'],
    ]);
  });

  it('should skip the statements before the table', () => {
    expect([...readPrefixTable(`import type { X } from 'x';\nconst other = 1;\n${table}`)]).toHaveLength(3);
  });

  it('should refuse a file with no idPrefix object literal', () => {
    expect(() => readPrefixTable('export const idPrefix = makeTable();')).toThrow(
      `${prefixTablePath}: no \`idPrefix\``,
    );
    expect(() => readPrefixTable('export const other = {};')).toThrow('no `idPrefix`');
  });
});

describe('kindsOf', () => {
  it("should read Id<'Name'> brands and exported prefixed kind schemas", () => {
    const kinds = kindsOf('packages/core/project/src/project-id.ts', projectOwner);
    expect(kinds.brands.map(({ name, line }) => [name, line])).toEqual([
      ['ProjectId', 5],
      ['WorkingCopyId', 7],
      ['StripeAccountId', 11],
    ]);
    expect(kinds.prefixedKinds.map(({ kind, prefix }) => [kind, prefix])).toEqual([
      ['ProjectId', { entry: 'project' }],
      ['WorkingCopyId', { entry: 'workingCopy' }],
      ['WorkingCopyId', { entry: 'workingCopy' }],
    ]);
  });

  it('should read a literal prefix, and skip schemas that name no table prefix', () => {
    const kinds = kindsOf(
      'a.ts',
      `export const a: IdSchema<A> = idSchema(prefixedIdFormat({ prefix: 'chat', noun: 'a' }));
export const b: IdSchema<B> = idSchema(prefixedIdFormat({ prefix: other.chat, noun: 'b' }));
export const c: IdSchema<C> = idSchema(prefixedIdFormat(input));
export const d: IdSchema<D> = idSchema(prefixedIdFormat({ noun: 'd', prefix }));
export const e: IdSchema<E> = idSchema(format);
export const f = idSchema(prefixedIdFormat({ prefix: idPrefix.chat, noun: 'f' }));
export const g: IdSchema<G> = makeSchema();
export const h: IdSchema<H> = idSchema();
export const i: IdSchema<I> = idSchema(prefixedIdFormat({ ...rest }));
export const j: IdSchema = idSchema(prefixedIdFormat({ prefix: idPrefix.chat, noun: 'j' }));
export const k: IdSchema<K> = idSchema(sha256DigestFormat({ noun: 'k' }));
export const l: IdSchema<L> = idSchema(prefixedIdFormat({ ['prefix']: idPrefix.chat }));
export const m: IdSchema<M> = idSchema(prefixedIdFormat({ prefix: \`chat\` }));
export let n: IdSchema<N> = idSchema(prefixedIdFormat({ prefix: idPrefix.chat, noun: 'n' })), o;
export function p() {}
type Q = Id<Name>;
type R = Id;`,
    );
    expect(kinds.prefixedKinds.map(({ kind, prefix }) => [kind, prefix])).toEqual([
      ['A', { literal: 'chat' }],
      ['N', { entry: 'chat' }],
    ]);
    expect(kinds.brands).toEqual([]);
  });
});

describe('kindsOf, review MINOR 6', () => {
  it('should resolve a format kept in a same-file const, and read re-exported and private kind schemas', () => {
    const kinds = kindsOf(
      'owner.ts',
      `const projectFormat = prefixedIdFormat({ prefix: idPrefix.project, noun: 'project id' });
const projectIdSchema: IdSchema<ProjectId> = idSchema(projectFormat);
export { projectIdSchema };
const legacySchema: IdSchema<WorkingCopyId> = idSchema(prefixedIdFormat({ prefix: idPrefix.project, noun: 'key' }));`,
    );
    expect(kinds.prefixedKinds.map(({ kind, prefix }) => [kind, prefix])).toEqual([
      ['ProjectId', { entry: 'project' }],
      ['WorkingCopyId', { entry: 'project' }],
    ]);
  });

  it('should read a brand declared through a qualified Id', () => {
    expect(kindsOf('a.ts', "export type ProjectId = ids.Id<'ProjectId'>;").brands.map(({ name }) => name)).toEqual([
      'ProjectId',
    ]);
  });
});

describe('findProblems', () => {
  const prefixes = readPrefixTable(table);

  it("should refuse a private schema that gives a kind another kind's prefix", () => {
    const migrated = kindsOf(
      'owner.ts',
      "const migratedSchema: IdSchema<WorkingCopyId> = idSchema(prefixedIdFormat({ prefix: idPrefix.project, noun: 'key' }));",
    );
    expect(findProblems(prefixes, [kindsOf('owner.ts', projectOwner), migrated])).toEqual([
      'prefix `proj` is shared by kinds ProjectId (owner.ts:6), WorkingCopyId (owner.ts:1)',
    ]);
  });

  it('should pass a workspace whose kinds are unique', () => {
    expect(findProblems(prefixes, [kindsOf('owner.ts', projectOwner)])).toEqual([]);
  });

  it('should refuse a brand name declared twice', () => {
    const again = kindsOf('apps/ui/app/ids.ts', "export type ProjectId = Id<'ProjectId'>;");
    expect(findProblems(prefixes, [kindsOf('owner.ts', projectOwner), again])).toEqual([
      'brand `ProjectId` is declared 2 times: owner.ts:5, apps/ui/app/ids.ts:1',
    ]);
  });

  it('should refuse two kinds that share a prefix, whether named by entry or literal', () => {
    const chats = kindsOf(
      'chat.ts',
      `export const chatIdSchema: IdSchema<ChatId> = idSchema(prefixedIdFormat({ prefix: idPrefix.chat, noun: 'chat id' }));
export const threadIdSchema: IdSchema<ThreadId> = idSchema(prefixedIdFormat({ prefix: 'chat', noun: 'thread id' }));`,
    );
    expect(findProblems(prefixes, [chats])).toEqual([
      'prefix `chat` is shared by kinds ChatId (chat.ts:1), ThreadId (chat.ts:2)',
    ]);
  });

  it('should allow one kind to declare its prefix in more than one exported schema', () => {
    const twice = kindsOf(
      'chat.ts',
      `export const chatIdSchema: IdSchema<ChatId> = idSchema(prefixedIdFormat({ prefix: idPrefix.chat, noun: 'chat id' }));
export const legacyChatIdSchema: IdSchema<ChatId> = idSchema(prefixedIdFormat({ prefix: idPrefix.chat, noun: 'chat' }));`,
    );
    expect(findProblems(prefixes, [twice])).toEqual([]);
  });

  it('should refuse a table whose entries share a prefix, and a kind naming an entry the table lacks', () => {
    const shared = readPrefixTable("export const idPrefix = { passkey: 'pk', publicKey: 'pk' } as const;");
    const missing = kindsOf(
      'tab.ts',
      "export const tabIdSchema: IdSchema<TabId> = idSchema(prefixedIdFormat({ prefix: idPrefix.tab, noun: 'tab id' }));",
    );
    expect(findProblems(shared, [missing])).toEqual([
      'kind `TabId` names `idPrefix.tab`, which the table does not hold (tab.ts:1)',
      `prefix \`pk\` is shared by table entries passkey, publicKey (${prefixTablePath})`,
    ]);
  });

  it("should never weigh another system's prefix against Tau's table", () => {
    const stripe = kindsOf(
      'billing.ts',
      "export const stripeAccountIdSchema: IdSchema<StripeAccountId> = idSchema(opaqueIdFormat({ noun: 'acct', maxLength: 255 }));",
    );
    expect(findProblems(readPrefixTable("export const idPrefix = { account: 'acct' };"), [stripe])).toEqual([]);
  });
});

describe('findProblems, one mint per kind', () => {
  const prefixes = readPrefixTable(table);
  const owner = kindsOf(
    'packages/core/project/src/project-id.ts',
    `${projectOwner}
export const generateProjectId = (): ProjectId => projectIdSchema.parse(generatePrefixedId(idPrefix.project));`,
  );

  it('should pass the mint its owner declares, by entry, literal or const, in any form of function', () => {
    const chats = kindsOf(
      'chat-id.ts',
      `const chatPrefix = 'chat';
const untouched = 1;
export type ChatId = Id<'ChatId'>;
export function generateChatId(): ChatId { return chatIdSchema.parse(generatePrefixedId(chatPrefix)); }`,
    );
    expect(chats.mints).toEqual([
      { prefix: { literal: 'chat' }, returns: 'ChatId', mint: 'generateChatId', file: 'chat-id.ts', line: 4 },
    ]);
    expect(findProblems(prefixes, [owner, chats])).toEqual([]);
  });

  it('should refuse a mint elsewhere and name the one to call, however it is written', () => {
    const elsewhere = kindsOf(
      'apps/ui/app/import.ts',
      `const id = generatePrefixedId('proj');
export const make = (): string => generatePrefixedId(idPrefix.project);
items.map(() => generatePrefixedId(idPrefix.project));`,
    );
    expect(findProblems(prefixes, [owner, elsewhere])).toEqual(
      [1, 2, 3].map(
        (line) =>
          `apps/ui/app/import.ts:${String(line)} mints a \`proj_\` id itself; call \`generateProjectId\` (packages/core/project/src/project-id.ts)`,
      ),
    );
  });

  it('should refuse a mint of a kind that has none, and a kind minted twice', () => {
    const keys = kindsOf(
      'keys.ts',
      `const key = generatePrefixedId(idPrefix.workingCopy);
export const again = (): ProjectId => projectIdSchema.parse(generatePrefixedId(idPrefix.project));`,
    );
    expect(findProblems(prefixes, [owner, keys])).toEqual([
      'keys.ts:1 mints a `wc_` id, and `WorkingCopyId` has no mint; declare one that returns `WorkingCopyId` in its kind module',
      'kind `ProjectId` is minted in 2 places: packages/core/project/src/project-id.ts:14, keys.ts:2',
    ]);
  });

  it("should refuse a mint with another kind's prefix, whether that kind has a format or only a mint", () => {
    const chats = kindsOf(
      'chat-id.ts',
      `export type ChatId = Id<'ChatId'>;
export const generateChatId = (): ChatId => chatIdSchema.parse(generatePrefixedId(idPrefix.project));`,
    );
    expect(findProblems(prefixes, [owner, chats])).toEqual([
      'chat-id.ts:2 mints a `proj_` id itself; call `generateProjectId` (packages/core/project/src/project-id.ts)',
    ]);
    const logs = kindsOf(
      'logs.ts',
      `export type LogId = Id<'LogId'>;
export type EntryId = Id<'EntryId'>;
export const generateLogId = (): LogId => logIdSchema.parse(generatePrefixedId('log'));
export const generateEntryId = (): EntryId => entryIdSchema.parse(generatePrefixedId('log'));`,
    );
    expect(findProblems(prefixes, [logs])).toEqual([
      'logs.ts:4 mints a `log_` id itself; call `generateLogId` (logs.ts)',
    ]);
  });

  it("should not count a token of no kind made inside a mint's own function", () => {
    const select = kindsOf(
      'select.ts',
      `const selectProject = (): ProjectId => {
  recordTrace(generatePrefixedId('trace'));
  return generateProjectId();
};`,
    );
    expect(findProblems(prefixes, [owner, select])).toEqual([]);
  });

  it('should read the prefix of a narrowed format', () => {
    const chats = kindsOf(
      'chat-id.ts',
      "export const chatIdSchema: IdSchema<ChatId> = idSchema(prefixedIdFormat({ prefix: 'chat', noun: 'c' }).refine(isShort).describe('A chat'));",
    );
    expect(findProblems(prefixes, [chats, kindsOf('b.ts', "generatePrefixedId('chat');")])).toEqual([
      'b.ts:1 mints a `chat_` id, and `ChatId` has no mint; declare one that returns `ChatId` in its kind module',
    ]);
  });

  it("should name the kind when its owner's mint has no name", () => {
    const chats = kindsOf(
      'chat-id.ts',
      `export type ChatId = Id<'ChatId'>;
export const mints = { chat: (): ChatId => chatIdSchema.parse(generatePrefixedId('chat')) };`,
    );
    const stray = kindsOf('b.ts', "generatePrefixedId('chat');");
    expect(findProblems(prefixes, [chats, stray])).toEqual([
      'b.ts:1 mints a `chat_` id itself; call `ChatId` (chat-id.ts)',
    ]);
  });

  it('should ignore a prefix no kind claims, and refuse one it cannot read', () => {
    const others = kindsOf(
      'a.ts',
      `const log = generatePrefixedId('log');
const id = generatePrefixedId(prefix);
const { nested } = { nested: generatePrefixedId(other.log) };
const none = generatePrefixedId();`,
    );
    expect(findProblems(prefixes, [others])).toEqual(
      [2, 3, 4].map(
        (line) =>
          `a.ts:${String(line)} mints with a prefix this check cannot read; name it as \`idPrefix.<entry>\` or a literal`,
      ),
    );
    const auth = kindsOf(
      'apps/libs/api-auth/src/config/better-auth.config.ts',
      'const generateId = ({ model }) => generatePrefixedId(prefixes[model]);',
    );
    expect(findProblems(prefixes, [auth])).toEqual([]);
  });
});

describe('kindModuleProblems', () => {
  const declaring = (file: string) => kindsOf(file, "export type PlanId = Id<'PlanId'>;");

  it.each([
    'a/plan-id.ts',
    'a/plan-ids.ts',
    'a/ids.ts',
    'a/digest-kinds.ts',
    'a/plan-digests.ts',
    'a/plan-id-schema.ts',
  ])('should accept a kind in %s', (file) => {
    expect(kindModuleProblems([declaring(file)], [])).toEqual([]);
  });

  it('should refuse a kind among other code, unless listed from before the rule', () => {
    expect(kindModuleProblems([declaring('a/plan.ts')], [])).toEqual([
      'a/plan.ts declares an id kind; move it to a kind module of its own (`<name>-id.ts`, `<name>-ids.ts`) that holds only kinds, their schemas and mints',
    ]);
    expect(kindModuleProblems([declaring('a/plan.ts')], ['a/plan.ts'])).toEqual([]);
  });

  it('should refuse a listed file that declares none any more, so the list only shrinks', () => {
    expect(kindModuleProblems([declaring('a/plan-id.ts')], ['a/plan.ts'])).toEqual([
      'a/plan.ts declares no kind any more; delete it from `kindModuleStrays`',
    ]);
  });
});

describe('isScanned', () => {
  it.each([
    ['packages/core/project/src/project-id.ts', true],
    ['apps/ui/app/routes/route.tsx', true],
    ['libs/chat/src/schemas/x.mts', true],
    ['scripts/src/check-id-kinds.ts', false],
    ['packages/core/project/src/project-id.test.ts', false],
    ['libs/ids/src/id-schema.test-d.ts', false],
    ['packages/runtime/src/testing/fixtures.ts', false],
    ['packages/runtime/src/fixtures/run-id.ts', false],
    ['apps/ui-e2e/src/support/ids.ts', false],
    ['packages/runtime/src/generated/x.ts', false],
    ['packages/runtime/src/types/x.d.ts', false],
    ['apps/ui/app/x.js', false],
  ])('%s is scanned: %s', (path, expected) => {
    expect(isScanned(path)).toBe(expected);
  });
});

describe('checkIdKinds', () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  const workspace = (files: Record<string, string>): string => {
    const root = mkdtempSync(join(tmpdir(), 'check-id-kinds-'));
    roots.push(root);
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    execFileSync('git', ['init', '-q'], { cwd: root });
    return root;
  };

  it('should read the table and every scanned source that declares a kind, tracked or not', () => {
    const root = workspace({
      [prefixTablePath]: table,
      'packages/core/project/src/project-id.ts': projectOwner,
      'apps/ui/app/plain.ts': 'export const x = 1;',
      'apps/ui/app/dup.test.ts': "export type ProjectId = Id<'ProjectId'>;",
    });
    expect(checkIdKinds(root, [])).toMatchObject({ problems: [], brands: 3, prefixedKinds: 3 });
  });

  it('should skip a tracked file the working tree deleted', () => {
    const root = workspace({
      [prefixTablePath]: table,
      'packages/core/project/src/project-id.ts': projectOwner,
      'apps/ui/app/gone.ts': "export type ProjectId = Id<'ProjectId'>;",
    });
    execFileSync('git', ['add', '.'], { cwd: root });
    rmSync(join(root, 'apps/ui/app/gone.ts'));
    expect(checkIdKinds(root, []).problems).toEqual([]);
  });

  it('should report a brand declared in two owners', () => {
    const root = workspace({
      [prefixTablePath]: table,
      'packages/core/project/src/project-id.ts': projectOwner,
      'apps/ui/app/ids.ts': "export type ChatId = Id<'ProjectId'>;",
    });
    expect(checkIdKinds(root, []).problems).toEqual([
      'brand `ProjectId` is declared 2 times: apps/ui/app/ids.ts:1, packages/core/project/src/project-id.ts:5',
    ]);
  });
});
