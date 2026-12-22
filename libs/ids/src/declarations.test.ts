import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/*
 * The helper's declarations compile for a consumer on the lowest zod the published packages accept as a peer
 * (`^4.1.0`), with `skipLibCheck: false`, so bundling it raises no peer floor (branded-ids blueprint, Finding 5).
 * The sentinel reproduces why: a declaration that names `$ZodBranded` (what a bare `.brand()` emits) fails there.
 */

const require = createRequire(import.meta.url);
const sourceDirectory = resolve(import.meta.dirname);
const floorZod = join(dirname(require.resolve('zod-floor/package.json')), 'index.d.ts');
const virtualDirectory = join(sourceDirectory, '__declarations__');

/** Emit the library's declarations with the workspace's zod, in memory. */
const emitDeclarations = (): Map<string, string> => {
  const options: ts.CompilerOptions = {
    declaration: true,
    emitDeclarationOnly: true,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: ts.ScriptTarget.ESNext,
    lib: ['lib.es2024.d.ts', 'lib.dom.d.ts'],
    types: [],
    strict: true,
    skipLibCheck: true,
    rootDir: sourceDirectory,
    outDir: virtualDirectory,
  };
  const program = ts.createProgram([join(sourceDirectory, 'index.ts'), join(sourceDirectory, 'testing.ts')], options);
  const emitted = new Map<string, string>();
  const result = program.emit(undefined, (fileName, text) => emitted.set(resolve(fileName), text));
  expect(result.diagnostics).toEqual([]);
  return emitted;
};

/** Type-check `consumer` against `declarations` and zod 4.1.0, with every library file checked. */
const checkConsumer = (declarations: ReadonlyMap<string, string>, consumer: string): string[] => {
  const consumerFile = join(virtualDirectory, 'consumer.ts');
  const files = new Map([...declarations, [consumerFile, consumer]]);
  const options: ts.CompilerOptions = {
    noEmit: true,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: ts.ScriptTarget.ESNext,
    lib: ['lib.es2024.d.ts', 'lib.dom.d.ts'],
    types: [],
    strict: true,
    skipLibCheck: false,
    paths: {
      zod: [floorZod],
      '@taucad/ids': [join(virtualDirectory, 'index.d.ts')],
      '@taucad/ids/testing': [join(virtualDirectory, 'testing.d.ts')],
      '#*.js': [join(virtualDirectory, '*.d.ts')],
    },
  };
  const host = ts.createCompilerHost(options);
  const { fileExists, readFile, getSourceFile } = host;
  host.fileExists = (fileName) => files.has(resolve(fileName)) || fileExists(fileName);
  host.readFile = (fileName) => files.get(resolve(fileName)) ?? readFile(fileName);
  host.getSourceFile = (fileName, languageVersion, ...rest) => {
    const text = files.get(resolve(fileName));
    return text === undefined
      ? getSourceFile(fileName, languageVersion, ...rest)
      : ts.createSourceFile(fileName, text, languageVersion);
  };
  const program = ts.createProgram([consumerFile], options, host);
  return ts
    .getPreEmitDiagnostics(program)
    .map(
      (diagnostic) =>
        `TS${String(diagnostic.code)} ${ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n').split('\n')[0] ?? ''}`,
    );
};

const consumer = `
import { z } from 'zod';
import { absentIfRefused, generatePrefixedId, idPrefix, idSchema, opaqueIdFormat, prefixedIdFormat, readStored, readStoredRows, sha256DigestFormat, warnSetAsideOnce } from '@taucad/ids';
import type { Id, IdSchema, SetAsideRow } from '@taucad/ids';
import { exampleId, examplePrefixedId } from '@taucad/ids/testing';

export type ProjectId = Id<'ProjectId'>;
export type RequestId = Id<'RequestId'>;
export type ContentDigest = Id<'ContentDigest', \`sha256:\${string}\`>;
export const projectIdSchema: IdSchema<ProjectId> = idSchema(prefixedIdFormat({ prefix: idPrefix.project, noun: 'project id' }));
export const requestIdSchema: IdSchema<RequestId> = idSchema(opaqueIdFormat({ noun: 'request id', maxLength: 128 }));
export const contentDigestSchema: IdSchema<ContentDigest> = idSchema(sha256DigestFormat({ noun: 'content digest' }));
export const generateProjectId = (): ProjectId => projectIdSchema.parse(generatePrefixedId(idPrefix.project));

const wire = z.object({ projectId: projectIdSchema, requestId: requestIdSchema.optional() });
export const parsed: ProjectId = wire.parse({ projectId: examplePrefixedId(idPrefix.project, 'a') }).projectId;
export const example: ProjectId = exampleId(projectIdSchema, 'a');
export const stored: ProjectId | undefined = readStored(projectIdSchema, 'p1');
const row = z.object({ projectId: projectIdSchema, requestId: absentIfRefused(requestIdSchema, warnSetAsideOnce('request')) });
const read = readStoredRows(row, []);
export const rows: ReadonlyArray<{ projectId: ProjectId; requestId?: RequestId | undefined }> = read.rows;
export const setAside: readonly SetAsideRow[] = read.setAside;
export const input: z.input<typeof wire> = { projectId: 'proj_a00000000000000000000' };
// @ts-expect-error -- a request id is not a project id
export const wrong: ProjectId = requestIdSchema.parse('r');
// @ts-expect-error -- a plain string is not a project id
export const plain: ProjectId = 'proj_a00000000000000000000';
`;

/* Each test type-checks a consumer with every library file, seconds of work that a busy machine doubles. */
describe('declarations on the zod peer floor (4.1.0)', { timeout: 30_000 }, () => {
  const declarations = emitDeclarations();

  it('should name kinds through Id and IdSchema only', () => {
    const emitted = [...declarations.values()].join('\n');
    expect(emitted).toContain('z.ZodType<T, string>');
    expect(emitted).not.toContain('$ZodBranded');
  });

  it('should compile a consumer with every library declaration checked', () => {
    expect(checkConsumer(declarations, consumer)).toEqual([]);
  });

  it("should fail there for a declaration that names zod's branded schema type (the sentinel)", () => {
    const branded = `import type { z } from 'zod';\nexport declare const s: z.core.$ZodBranded<z.ZodString, 'ProjectId', 'out'>;\n`;
    expect(checkConsumer(declarations, branded)).toEqual([
      expect.stringMatching(/^TS2314 Generic type '\$ZodBranded' requires 2 type argument\(s\)\./u),
    ]);
  });
});
