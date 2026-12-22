import { describe, expect, it } from 'vitest';
import { indexKinds, renderIndex } from '#id-kind-index.js';

/** Reads the files of a workspace held in memory. */
const readerOf =
  (files: Readonly<Record<string, string>>) =>
  (path: string): string | undefined =>
    files[path];

const manifest = (name: string, exports: Readonly<Record<string, unknown>>): string =>
  JSON.stringify({ name, exports });

/** The index of an in-memory workspace: its TypeScript files are the scanned ones. */
const indexOf = (files: Readonly<Record<string, string>>) =>
  Object.fromEntries(
    indexKinds(
      Object.keys(files).filter((path) => path.endsWith('.ts')),
      readerOf(files),
    ),
  );

const runs = `
import type { Id, IdSchema } from '@taucad/ids';

const other = 1;

/** One run: the agent's work on one {@link TurnId turn}, e.g. Its second sentence is left out.
 *
 * @public
 */
export type RunId = Id<'RunId'>;
export const runIdSchema: IdSchema<RunId> = idSchema(format);
/** A run an earlier build named */
export type LegacyRunId = Id<'LegacyRunId'>;
export const olderRunNames: IdSchema<LegacyRunId> = idSchema(format);
export type StoredRunId =
  | RunId
  | LegacyRunId;
export const storedRunIdSchema: z.ZodType<StoredRunId, string> = z.union([runIdSchema, olderRunNames]);
`;

describe('indexKinds', () => {
  it('should index each kind with its file, project, schema and first sentence, and each name for a union of kinds', () => {
    const index = indexOf({ 'packages/a/package.json': '{}', 'packages/a/src/run-id.ts': runs });
    const place = { file: 'packages/a/src/run-id.ts', project: 'packages/a' };

    expect(Object.entries(index)).toEqual([
      ['RunId', { ...place, schema: 'runIdSchema', summary: "One run: the agent's work on one `TurnId`, e.g." }],
      ['LegacyRunId', { ...place, schema: 'olderRunNames', summary: 'A run an earlier build named.' }],
      ['StoredRunId', { ...place, schema: 'storedRunIdSchema', of: ['RunId', 'LegacyRunId'] }],
    ]);
  });

  it('should follow a name for a name of a kind, and leave out one that holds anything else', () => {
    const index = indexOf({
      'packages/a/package.json': '{}',
      'packages/a/src/name.ts': `export type ChatName = StoredName;
export type StoredName = RunId;
export type Mixed = RunId | string;
export type Boxed = RunId | Box<string>;
export type Generic = RunId<string>;`,
      'packages/a/src/run-id.ts':
        "export type RunId = Id<'RunId'>;\nexport type Open = Id<Name>;\nexport type X = Map<Id<'X'>>;",
    });

    expect(Object.keys(index).toSorted()).toEqual(['ChatName', 'RunId', 'StoredName']);
    expect(index['ChatName']).toMatchObject({ of: ['StoredName'] });
  });

  it('should name the subpath nearest the declaration, before the root and before a longer one', () => {
    const exported = (exports: Readonly<Record<string, unknown>>, files: Readonly<Record<string, string>> = {}) =>
      indexOf({
        'packages/a/package.json': manifest('@taucad/a', exports),
        'packages/a/src/run-id.ts': "export type RunId = Id<'RunId'>;",
        'packages/a/src/index.ts': "export type { RunId } from '#run-id.js';\nexport * from './index.js';",
        'packages/a/src/wire/index.ts': "export * from '../run-id.js';\nexport { other } from '#missing.js';",
        ...files,
      })['RunId']?.import;

    expect(exported({ '.': './src/index.ts', './package.json': './package.json' })).toBe('@taucad/a');
    expect(exported({ '.': './src/index.ts', './wire': './src/wire/index.ts' })).toBe('@taucad/a/wire');
    expect(exported({ '.': './src/index.ts', './run-id': './src/run-id.ts' })).toBe('@taucad/a/run-id');
    expect(exported({ './runs/run-id': './src/run-id.ts', './run-id': './src/run-id.ts' })).toBe('@taucad/a/run-id');
    expect(exported({ './x': { import: './dist/x.mjs' }, './y': './src/y.ts' })).toBeUndefined();
    expect(
      exported({ './y': './src/y.ts' }, { 'packages/a/src/y.ts': "export { b } from 'other';\nexport * from 'zod';" }),
    ).toBeUndefined();
  });

  it("should say where a kind's schema is exported when that is not where its type is", () => {
    const schema = 'const runIdSchema: IdSchema<RunId> = idSchema(format);';
    const runId = (declaration: string, files: Readonly<Record<string, string>> = {}) =>
      indexOf({
        'packages/a/package.json': manifest('@taucad/a', { '.': './src/index.ts', './wire': './src/wire.ts' }),
        'packages/a/src/run-id.ts': `export type RunId = Id<'RunId'>;\n${declaration}`,
        'packages/a/src/index.ts': "export type { RunId } from '#run-id.js';",
        ...files,
      })['RunId'];
    const wire = { 'packages/a/src/wire.ts': "export { runIdSchema } from '#run-id.js';" };

    expect(runId(`export ${schema}`, wire)).toMatchObject({ import: '@taucad/a', schemaImport: '@taucad/a/wire' });
    expect(runId(`export ${schema}`)).toMatchObject({ import: '@taucad/a', schemaImport: false });
    expect(runId(schema, wire)).toMatchObject({ schema: 'runIdSchema', schemaImport: false });
  });

  it('should find no kinds in a workspace without one, and skip a file it cannot read', () => {
    expect(indexOf({ 'packages/a/src/x.ts': 'export type A = B;' })).toEqual({});
    expect(indexKinds(['gone.ts'], () => undefined).size).toBe(0);
  });

  it('should index a kind of a file under no package', () => {
    expect(indexOf({ 'src/run-id.ts': "export type RunId = Id<'RunId'>;" })['RunId']).toEqual({
      file: 'src/run-id.ts',
      project: '.',
    });
  });
});

describe('renderIndex', () => {
  it('should write one line a kind in name order, so branches that add kinds rarely meet', () => {
    const kind = { file: 'a.ts', project: 'a' };
    expect(
      renderIndex(
        new Map([
          ['RunId', kind],
          ['ChatId', kind],
          ['TurnId', kind],
        ]),
      )
        .split('\n')
        .slice(3, 8),
    ).toEqual([
      'export const idKinds = {',
      '  ChatId: {"file":"a.ts","project":"a"},',
      '  RunId: {"file":"a.ts","project":"a"},',
      '  TurnId: {"file":"a.ts","project":"a"},',
      '};',
    ]);
  });
});
