import {
  createKernelError,
  createKernelParameterDeclaration,
  createKernelSuccess,
  defineKernel,
  fieldMimeType,
  joinRelativePath,
} from '@taucad/runtime/kernel';
import type { KernelFileSystem, KernelIssue } from '@taucad/runtime/kernel';

import { compileModel } from '#compile.js';
import { linkModel } from '#link.js';
import { readDeclarations } from '#source.js';
import type { SourceParameter } from '#source.js';
import { resolveTexturePath } from '#textures.js';
import { compilerValidator, nagaValidator } from '#validator.js';
import type { WgslShaderCompiler, WgslValidator } from '#validator.js';

/** How far below the entry's folder imported files are looked for, and how many are read at most. */
const importDepth = 3;
const importFiles = 64;
const skippedFolders = new Set(['node_modules', 'dist', 'build', 'out']);

const decoder = new TextDecoder();

/** The entry and every `.wgsl`/`.wesl` file under its folder that a `package::` import may name. */
const readModelFiles = async (filesystem: KernelFileSystem, entry: string): Promise<Map<string, string>> => {
  const files = new Map<string, string>([[entry, decoder.decode(await filesystem.readFile(entry))]]);
  const folder = entry.includes('/') ? entry.slice(0, entry.lastIndexOf('/')) : '';
  const visit = async (directory: string, depth: number): Promise<void> => {
    let listing: Awaited<ReturnType<KernelFileSystem['readdirStat']>>;
    try {
      listing = await filesystem.readdirStat(directory);
    } catch {
      return;
    }
    for (const item of listing.toSorted((left, right) => (left.name < right.name ? -1 : 1))) {
      if (files.size >= importFiles) {
        return;
      }
      const path = joinRelativePath(directory, item.name);
      if (item.type === 'dir') {
        if (depth < importDepth && !item.name.startsWith('.') && !skippedFolders.has(item.name)) {
          // oxlint-disable-next-line no-await-in-loop -- a bounded walk in name order keeps the file set stable.
          await visit(path, depth + 1);
        }
      } else if (/\.w[ge]sl$/u.test(item.name) && !files.has(path)) {
        // oxlint-disable-next-line no-await-in-loop -- as above.
        files.set(path, decoder.decode(await filesystem.readFile(path)));
      }
    }
  };
  await visit(folder, 0);
  return files;
};

/** One parameter's JSON schema: its type, default, range, description, label and unit. */
const parameterSchema = (parameter: SourceParameter): Record<string, unknown> => ({
  type: parameter.type === 'bool' ? 'boolean' : parameter.type === 'f32' ? 'number' : 'integer',
  default: parameter.default,
  ...(parameter.label === undefined ? {} : { title: parameter.label }),
  ...(parameter.description === undefined ? {} : { description: parameter.description }),
  ...(parameter.minimum === undefined ? {} : { minimum: parameter.minimum }),
  ...(parameter.maximum === undefined ? {} : { maximum: parameter.maximum }),
  ...(parameter.type === 'u32' && parameter.minimum === undefined ? { minimum: 0 } : {}),
  ...(parameter.unit === undefined || parameter.type === 'bool' ? {} : { 'x-tau-unit': parameter.unit }),
});

/** A raw model the kernel refused; the runtime reports its located issues. */
class WgslModelError extends Error {
  public readonly issues: KernelIssue[];

  public constructor(issues: readonly KernelIssue[]) {
    super(issues.map((issue) => issue.message).join('; '));
    this.issues = [...issues];
  }
}

/**
 * Options for {@link createWgslKernel}.
 *
 * @public
 */
export type CreateWgslKernelOptions = Readonly<{
  /**
   * Validate with the host GPU's own compiler instead of naga, such as Chromium's Tint reached from a host with no
   * WebGPU of its own (Tau Desktop's kernel utility). naga-wasm is then never loaded. A compiler that cannot run refuses
   * the model with its reason. Default: naga.
   */
  compileShader?: WgslShaderCompiler;
}>;

/* oxlint-disable typescript/explicit-module-boundary-types -- defineKernel's exact inferred contract is the public type, as in `createOpenrscadKernel`. */
/**
 * Raw WGSL kernel (blueprint WP-03) with a chosen validator: a `.wgsl` or `.wesl` file that defines
 * `fn field(p: vec3f) -> f32` becomes a field artifact (`model/vnd.tau.field+json`) that the viewer draws on the GPU.
 * Parameters are `override` declarations with `// @param` lines; textures and a clock are `// @texture` and `// @time`
 * lines (contract v0 section 4). Linking, the contract check and validation run here.
 *
 * @param options - The validator; naga when omitted.
 * @returns The kernel factory.
 * @public
 */
export const createWgslKernel = ({ compileShader }: CreateWgslKernelOptions = {}) =>
  defineKernel({
    id: 'wgsl',
    extensions: ['wgsl', 'wesl'],
    name: 'WgslKernel',
    version: '1.0.0',
    views: {
      field: { title: 'Field', mimeType: fieldMimeType },
    },
    exports: {},

    async initialize(): Promise<{ validate: WgslValidator }> {
      if (compileShader !== undefined) {
        return { validate: compilerValidator(compileShader) };
      }
      // Naga (790 KB gzip) loads only when a field model is first opened.
      const module = await import('naga-wasm');
      await module.init();
      return { validate: nagaValidator({ parseWgsl: module.parseWgsl, validate: module.validate }) };
    },

    async resolve({ entryPath }, services) {
      const files = await readModelFiles(services.filesystem, entryPath);
      // The entry's import closure, so editing a sibling model does not render this one again. A model that does not
      // link yet depends on every candidate, so the edit that fixes its import renders it.
      const linked = await linkModel({ entry: entryPath, files });
      const { textures } = readDeclarations(files.get(entryPath) ?? '');
      const texturePaths = textures.flatMap((texture) => {
        const resolved = resolveTexturePath(entryPath, texture.file);
        return 'path' in resolved ? [resolved.path] : [];
      });
      return { resolved: [...('files' in linked ? linked.files : files.keys()), ...texturePaths], unresolved: [] };
    },

    async describe({ entryPath }, services) {
      const source = decoder.decode(await services.filesystem.readFile(entryPath));
      const { parameters, problems } = readDeclarations(source);
      if (problems.length > 0) {
        return createKernelError(
          problems.map(
            (problem): KernelIssue => ({
              message: problem.message,
              code: problem.code ?? 'SHADER_INVALID',
              location: {
                fileName: entryPath,
                startLineNumber: problem.position.line,
                startColumn: problem.position.column,
              },
              type: 'compilation',
              severity: 'error',
            }),
          ),
        );
      }
      return createKernelSuccess({
        parameters: createKernelParameterDeclaration(
          Object.fromEntries(parameters.map((parameter) => [parameter.name, parameter.default])),
          {
            type: 'object',
            properties: Object.fromEntries(parameters.map((parameter) => [parameter.name, parameterSchema(parameter)])),
            additionalProperties: false,
          },
          { id: 'urn:taucad:wgsl:parameters', name: 'WgslParameters' },
        ),
      });
    },

    async evaluate({ entryPath, parameters }, services, context) {
      const result = await compileModel({
        entry: entryPath,
        files: await readModelFiles(services.filesystem, entryPath),
        parameters,
        readFile: async (path) => services.filesystem.readFile(path),
        validate: context.validate,
        tracer: services.tracer,
      });
      if ('issues' in result) {
        throw new WgslModelError(result.issues);
      }
      return { handle: result.content, views: ['field'] };
    },

    async render({ handle }) {
      return { content: handle };
    },
  });
/* oxlint-enable typescript/explicit-module-boundary-types */

/**
 * Raw WGSL kernel validating with naga: {@link createWgslKernel} with its defaults.
 *
 * @public
 */
export const wgslKernel = createWgslKernel();
