import {
  createKernelError,
  createKernelParameterDeclaration,
  createKernelSuccess,
  defineKernel,
  fieldMimeType,
  gltfExportConventionSchema,
  joinRelativePath,
} from '@taucad/runtime/kernel';
import { createExportFile } from '@taucad/runtime/types';
import type { KernelFileSystem, KernelIssue } from '@taucad/runtime/kernel';

import { compileModel } from '#compile.js';
import { linkModel } from '#link.js';
import { readDeclarations } from '#source.js';
import type { SourceParameter } from '#source.js';
import { resolveTexturePath } from '#textures.js';
import type { WgslFieldSamplerOpener, WgslWebGl2SamplerOpener } from '#mesh-sampler.js';
import { compilerValidator } from '#validator.js';
import type { WgslValidator } from '#validator.js';
import type { WgslShaderCompiler } from '#webgpu.js';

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
 * The WebGL2 fallback, loaded only when a job falls back to it: a host with a WebGPU adapter never loads naga.
 *
 * @param load - Loads the opener.
 * @returns An opener that loads the real one on its first call.
 */
const lazyWebGl2 =
  (load: () => Promise<WgslWebGl2SamplerOpener>): WgslWebGl2SamplerOpener =>
  async (program, job) =>
    (await load())(program, job);

/** Options of {@link defineWgslKernel}: the validator and, optionally, where the mesher samples. */
export type DefineWgslKernelOptions = Readonly<{
  /** Loads the validator when the kernel initializes. */
  loadValidator: () => Promise<WgslValidator>;
  /**
   * Loads the mesher's WebGL2 fallback when a host with no WebGPU adapter meshes; without one such a host refuses with
   * `GPU_UNAVAILABLE`, and the kernel neither loads nor bundles naga.
   */
  loadWebGl2Sampler?: () => Promise<WgslWebGl2SamplerOpener>;
  /** The host's sampler. Given, it is the mesher's only route: neither `navigator.gpu` nor WebGL2 is tried. */
  openFieldSampler?: WgslFieldSamplerOpener;
}>;

/* oxlint-disable typescript/explicit-module-boundary-types -- defineKernel's exact inferred contract is the public type, as in `createOpenrscadKernel`. */
/**
 * The WGSL kernel over a validator loader: the one definition behind {@link createWgslKernel} and naga's `wgslKernel`.
 *
 * @param options - The validator loader, and the mesher's WebGL2 fallback or the host's sampler, if any.
 * @returns The kernel factory.
 */
export const defineWgslKernel = ({ loadValidator, loadWebGl2Sampler, openFieldSampler }: DefineWgslKernelOptions) =>
  defineKernel({
    id: 'wgsl',
    extensions: ['wgsl', 'wesl'],
    name: 'WgslKernel',
    // 1.1.0: a build offers the meshed `model` view and mesh exports beside the field.
    version: '1.1.0',
    views: {
      field: { title: 'Field', mimeType: fieldMimeType },
      // The field meshed on the GPU (blueprint WP-11), for every consumer that reads a GLB and not a field.
      model: { title: 'Model', mimeType: 'model/gltf-binary' },
    },
    // STL, 3MF and the other mesh formats reach these through the GLB transcoders, with the colour.
    exports: {
      glb: {
        title: 'glTF binary',
        mimeType: 'model/gltf-binary',
        extension: 'glb',
        optionsSchema: gltfExportConventionSchema,
      },
      gltf: {
        title: 'glTF JSON',
        mimeType: 'model/gltf+json',
        extension: 'gltf',
        optionsSchema: gltfExportConventionSchema,
      },
    },

    async initialize(): Promise<{ validate: WgslValidator }> {
      return { validate: await loadValidator() };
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
      return { handle: result.content, views: ['field', 'model'] };
    },

    async render(input, services) {
      if (input.view === 'field') {
        return { content: input.handle };
      }
      // The mesher loads only when a mesh is asked for.
      const { fieldMeshCells, meshField, writeFieldMesh } = await import('#mesh.js');
      const meshed = await meshField(input.handle, {
        cells: fieldMeshCells.view,
        signal: services.signal,
        // The host's sampler, when given, is the only route; `createWgslMeshSampler` never tries the fallback then.
        ...(openFieldSampler ? { openFieldSampler } : {}),
        ...(loadWebGl2Sampler ? { webgl2: lazyWebGl2(loadWebGl2Sampler) } : {}),
      });
      return { content: writeFieldMesh(meshed, 'glb') };
    },

    async export(input, services) {
      const { fieldMeshCells, meshField, writeFieldMesh } = await import('#mesh.js');
      const meshed = await meshField(input.handle, {
        cells: fieldMeshCells.export,
        signal: services.signal,
        // The host's sampler, when given, is the only route; `createWgslMeshSampler` never tries the fallback then.
        ...(openFieldSampler ? { openFieldSampler } : {}),
        ...(loadWebGl2Sampler ? { webgl2: lazyWebGl2(loadWebGl2Sampler) } : {}),
      });
      const bytes = writeFieldMesh(meshed, input.exportId, {
        coordinateSystem: input.options.coordinateSystem,
        unit: input.options.unit,
      });
      return { files: [createExportFile(input.exportId, `model.${input.exportId}`, bytes)] };
    },
  });
/**
 * Options for {@link createWgslKernel}.
 *
 * @public
 */
export type CreateWgslKernelOptions = Readonly<{
  /**
   * The host GPU's own compiler, such as Chromium's Tint reached from a host with no WebGPU of its own (Tau Desktop's
   * kernel utility). A compiler that cannot run refuses the model with its reason.
   */
  compileShader: WgslShaderCompiler;
  /**
   * Where this kernel's mesher samples the field (the `model` view and the mesh exports). When given, it is the only
   * route: the kernel neither asks `navigator.gpu` nor falls back to WebGL2. Omitted, the kernel samples on its own
   * host's WebGPU. Tau Desktop's kernel utility, which has no WebGPU, opens each job on a window's GPU.
   */
  openFieldSampler?: WgslFieldSamplerOpener;
}>;

/**
 * Raw WGSL kernel (blueprint WP-03) that validates with a host's WebGPU compiler instead of naga, which it never loads
 * or bundles: a `.wgsl` or `.wesl` file that defines `fn field(p: vec3f) -> f32` becomes a field artifact
 * (`model/vnd.tau.field+json`). Its mesher samples on the host's `openFieldSampler` when given, otherwise on
 * `navigator.gpu`. Everything else is `wgslKernel`'s.
 *
 * @param options - The compiler, and optionally the host's field sampler.
 * @returns The kernel factory.
 * @public
 */
export const createWgslKernel = ({ compileShader, openFieldSampler }: CreateWgslKernelOptions) =>
  defineWgslKernel({
    loadValidator: async () => compilerValidator(compileShader),
    ...(openFieldSampler ? { openFieldSampler } : {}),
  });
/* oxlint-enable typescript/explicit-module-boundary-types */
