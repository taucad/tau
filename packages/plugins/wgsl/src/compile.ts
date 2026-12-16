import type { FieldEntries, FieldRender } from '@taucad/field-core';
import { FieldProgramError, createFieldGlue, createFieldProgram, fieldLimits } from '@taucad/field-core';
import type { KernelIssue, KernelServices } from '@taucad/runtime/kernel';

import { checkContract, entryNames } from '#contract-check.js';
import { linkModel, mapModuleLine } from '#link.js';
import type { LinkedModule } from '#link.js';
import { blankComments, braceDepths, prefixModuleNames } from '#scan.js';
import type { Position } from '#scan.js';
import { readDeclarations } from '#source.js';
import type { SourceDeclarations } from '#source.js';
import { loadTexture, resolveTexturePath } from '#textures.js';
import type { LoadedTexture } from '#textures.js';
import type { WgslValidator } from '#validator.js';

/** The prefix the kernel gives every module-scope name as its last step (contract section 3). */
export const modulePrefix = 'm_';

/** What compiling a raw model needs from its host. */
export type CompileInput = Readonly<{
  /** The entry's rooted path. */
  entry: string;
  /** Every `.wgsl`/`.wesl` file the model may import, by rooted path, the entry included. */
  files: ReadonlyMap<string, string>;
  /** Parameter values by name; a missing one takes its declared default. */
  parameters: Readonly<Record<string, unknown>>;
  /** Read a texture file's bytes; rejects when it is missing. */
  readFile: (path: string) => Promise<Uint8Array<ArrayBuffer>>;
  /** Validates a whole module: naga by default, or the host GPU's own compiler (Tint) on desktop. */
  validate: WgslValidator;
  /** Times the link (`wgsl.link`) and validation (`wgsl.validate`) stages (blueprint section 4.9). */
  tracer?: KernelServices['tracer'];
}>;

/** A compiled model: the envelope's JSON text, or the located issues that stopped it. */
export type CompileResult = Readonly<{ content: string } | { issues: readonly KernelIssue[] }>;

/** Where an issue points: an authored file and a 1-based position in it. */
type IssueSite = Readonly<{ file: string; position: Position }>;

const site = (file: string | undefined, position: Position | undefined): IssueSite | undefined =>
  file === undefined || position === undefined ? undefined : { file, position };

const shaderIssue = (
  message: string,
  at: IssueSite | undefined,
  code: KernelIssue['code'] = 'SHADER_INVALID',
): KernelIssue => ({
  message,
  code,
  ...(at === undefined
    ? {}
    : { location: { fileName: at.file, startLineNumber: at.position.line, startColumn: at.position.column } }),
  type: 'compilation',
  severity: 'error',
});

/** An issue at a module position, mapped to the author's file through the spans (line kept, column kept). */
const moduleIssue = (linked: LinkedModule, message: string, position: Position | undefined): KernelIssue => {
  const authored = position === undefined ? undefined : mapModuleLine(linked.sources, position.line);
  return authored
    ? shaderIssue(message, { file: authored.file, position: { line: authored.line, column: position!.column } })
    : shaderIssue(message, undefined);
};

/**
 * Imported files declare no parameter: an `override` there is refused at its line (contract section 4.1). Only the
 * files the entry's link read are checked; a sibling model the entry does not import keeps its own parameters.
 */
const importedOverrides = (input: CompileInput, imported: readonly string[]): KernelIssue[] =>
  imported
    .filter((path) => path !== input.entry)
    .flatMap((path) => {
      const blanked = blankComments(input.files.get(path) ?? '');
      const depths = braceDepths(blanked);
      return [...blanked.matchAll(/\boverride\s+([A-Za-z_]\w*)/gu)]
        .filter((match) => depths[match.index] === 0)
        .map((match) => {
          const line = blanked.slice(0, match.index).split('\n').length;
          const column = match.index - blanked.lastIndexOf('\n', match.index - 1);
          return shaderIssue(
            `"${match[1]!}" is an override in an imported file; declare parameters in the model's own file.`,
            { file: path, position: { line, column } },
          );
        });
    });

/** Replace each parameter's and the clock's `override` line with its private slot, one line for one line. */
const lower = (code: string, declarations: SourceDeclarations): string | undefined => {
  let lowered = code;
  const slots = [
    ...declarations.parameters.map(({ name, type }) => ({ name, type: type as string })),
    ...(declarations.clock ? [{ name: declarations.clock.name, type: 'f32' }] : []),
  ];
  for (const { name, type } of slots) {
    const declaration = new RegExp(String.raw`^([ \t]*)override\s+${name}\b[^;\n]*;`, 'mu');
    if (!declaration.test(lowered)) {
      return undefined;
    }
    lowered = lowered.replace(declaration, `$1var<private> ${name}: ${type};`);
  }
  return lowered;
};

const coerce = (type: string, value: unknown, fallback: number | boolean): number | boolean => {
  if (type === 'bool') {
    return typeof value === 'boolean' ? value : fallback;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return type === 'f32' ? value : type === 'u32' ? Math.max(0, Math.trunc(value)) : Math.trunc(value);
};

/**
 * Compile a raw `.wgsl` model into a field envelope (blueprint section 4.5, contract section 4): read its
 * declarations, link it, load its textures, lower its parameters, run the contract check and the validator on the
 * module alone, prefix its names, build the envelope, and validate again with the reference glue. Every issue carries
 * the author's file, line and column where one exists. naga uses no GPU; a GPU compiler validator is the host's.
 *
 * @param input - The entry, its files, the parameter values, a file reader and the validator.
 * @returns The envelope's JSON text, or the issues.
 */
export async function compileModel(input: CompileInput): Promise<CompileResult> {
  const source = input.files.get(input.entry);
  if (source === undefined) {
    return { issues: [shaderIssue(`The model file "${input.entry}" could not be read.`, undefined)] };
  }
  const declarations = readDeclarations(source);
  const declarationIssues = declarations.problems.map((problem) =>
    shaderIssue(problem.message, site(input.entry, problem.position), problem.code ?? 'SHADER_INVALID'),
  );
  if (declarations.textures.length > fieldLimits.textures) {
    declarationIssues.push(
      shaderIssue(
        `A model has at most ${String(fieldLimits.textures)} textures; this one declares ${String(declarations.textures.length)}.`,
        { file: input.entry, position: { line: declarations.textures[fieldLimits.textures]!.line, column: 1 } },
        'RESOURCE_LIMIT',
      ),
    );
  }
  if (declarationIssues.length > 0) {
    return { issues: declarationIssues };
  }

  const linkSpan = input.tracer?.startSpan('wgsl.link', { files: input.files.size });
  const linkedResult = await linkModel({ entry: input.entry, files: input.files });
  linkSpan?.end({ ok: !('problem' in linkedResult) });
  if ('problem' in linkedResult) {
    const { problem } = linkedResult;
    return { issues: [shaderIssue(problem.message, site(problem.file, problem.position))] };
  }
  const { linked } = linkedResult;
  const overrideIssues = importedOverrides(input, linkedResult.files);
  if (overrideIssues.length > 0) {
    return { issues: overrideIssues };
  }

  const textures: LoadedTexture[] = [];
  const textureIssues: KernelIssue[] = [];
  let texelBytes = 0;
  for (const texture of declarations.textures) {
    const at = { line: texture.line, column: 1 };
    const resolved = resolveTexturePath(input.entry, texture.file);
    if ('problem' in resolved) {
      textureIssues.push(shaderIssue(resolved.problem, site(input.entry, at)));
      continue;
    }
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      // oxlint-disable-next-line no-await-in-loop -- at most four textures, read in declaration order.
      bytes = await input.readFile(resolved.path);
    } catch {
      textureIssues.push(
        shaderIssue(`Texture file "${texture.file}" was not found next to this file.`, site(input.entry, at)),
      );
      continue;
    }
    const loaded = loadTexture(texture, bytes);
    if ('problem' in loaded) {
      textureIssues.push(shaderIssue(loaded.problem.message, site(input.entry, at), loaded.problem.code));
      continue;
    }
    texelBytes += loaded.texture.texels.length;
    if (texelBytes > fieldLimits.texelBytes) {
      textureIssues.push(
        shaderIssue(
          `The textures hold more than ${String(fieldLimits.texelBytes)} bytes of texels together; use smaller images.`,
          site(input.entry, at),
          'RESOURCE_LIMIT',
        ),
      );
      continue;
    }
    textures.push(loaded.texture);
  }
  if (textureIssues.length > 0) {
    return { issues: textureIssues };
  }

  const lowered = lower(linked.code, declarations);
  if (lowered === undefined) {
    return {
      issues: [shaderIssue('A parameter declaration was lost while linking; this is a Tau defect.', undefined)],
    };
  }
  const slots = new Set([
    ...declarations.parameters.map(({ name }) => name),
    ...(declarations.clock ? [declarations.clock.name] : []),
  ]);
  const contractProblems = checkContract(lowered, { slots, textures });
  if (contractProblems.length > 0) {
    return { issues: contractProblems.map((problem) => moduleIssue(linked, problem.message, problem.position)) };
  }
  const validateSpan = input.tracer?.startSpan('wgsl.validate', { pass: 'module' });
  const alone = await input.validate(lowered);
  validateSpan?.end({ ok: alone === undefined });
  if (alone) {
    return { issues: [moduleIssue(linked, alone.message, alone.position)] };
  }

  const { code, renamed } = prefixModuleNames(lowered, modulePrefix);
  const entryName = (name: string): string => renamed.get(name) ?? `${modulePrefix}${name}`;
  const declared = new Set(entryNames.filter((name) => renamed.has(name)));
  const entries: FieldEntries = {
    field: entryName('field'),
    ...(declared.has('material') ? { material: entryName('material') } : {}),
    ...(declared.has('gradient') ? { gradient: entryName('gradient') } : {}),
  };
  const bounds = declarations.bounds!;
  const fileName = input.entry.slice(input.entry.lastIndexOf('/') + 1).replace(/\.w[ge]sl$/u, '');
  const render: FieldRender = {
    code,
    entries,
    uniforms: declarations.parameters.map((parameter) => ({
      name: entryName(parameter.name),
      type: parameter.type,
      pointer: `/${parameter.name}`,
      value: coerce(parameter.type, input.parameters[parameter.name], parameter.default),
    })),
    bounds: { min: bounds.min, max: bounds.max, quality: 'declared' },
    distance: { quality: 'bound', stepScale: declarations.stepScale },
    part: { id: fileName, name: fileName },
    ...(textures.length > 0 ? { textures } : {}),
    ...(declarations.clock
      ? {
          time: {
            name: entryName(declarations.clock.name),
            default: declarations.clock.default,
            ...(declarations.clock.loop === undefined ? {} : { loop: declarations.clock.loop }),
          },
        }
      : {}),
    sources: linked.sources,
  };
  let program: ReturnType<typeof createFieldProgram>;
  try {
    program = createFieldProgram(render);
  } catch (error) {
    const limit = error instanceof FieldProgramError || /limit|at most|bytes/iu.test(String(error));
    return {
      issues: [
        shaderIssue(
          error instanceof Error ? error.message : String(error),
          { file: input.entry, position: { line: 1, column: 1 } },
          limit ? 'RESOURCE_LIMIT' : 'SHADER_INVALID',
        ),
      ],
    };
  }
  const glueSpan = input.tracer?.startSpan('wgsl.validate', { pass: 'glue' });
  const withGlue = await input.validate(`${code}\n${createFieldGlue(program, { entries: true })}`);
  glueSpan?.end({ ok: withGlue === undefined });
  if (withGlue) {
    return { issues: [moduleIssue(linked, withGlue.message, withGlue.position)] };
  }
  return { content: JSON.stringify(program) };
}
