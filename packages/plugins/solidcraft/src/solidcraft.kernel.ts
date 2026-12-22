/**
 * SolidCraft Code kernel (beta): TSX models run on SolidCraft's own engine. Upstream's client compiles the model's
 * elements to engine commands, and the engine builds, meshes and writes the design.
 */

import {
  convertRawIssuesToKernelIssues,
  createFrameClassifier,
  createKernelError,
  createKernelParameterDeclaration,
  createKernelSuccess,
  defineKernel,
  deriveLocationFromFrames,
  isRecordObject,
  parseStackTrace,
  registerKernelModule,
  resolveSourcePath,
  toVmEntryPath,
} from '@taucad/runtime/kernel';
import type { KernelServices } from '@taucad/runtime/kernel';
import { createExportFile } from '@taucad/runtime/types';
import type { ErrorLocation, KernelIssue } from '@taucad/runtime/types';
import { locateNodes, solidcraftClassicJsx, solidcraftJsxRuntime, solidcraftModule } from '#solidcraft.authoring.js';
import { Compiler, link, parameterExpression } from '#solidcraft.client.js';
import type { Node } from '#solidcraft.client.js';
import { SolidcraftEngine } from '#solidcraft.engine.js';
import type { Design } from '#solidcraft.engine.js';
import { metalLook } from '#solidcraft.looks.js';
import { describeParams, parameterSchemaOf } from '#solidcraft.parameters.js';
import { solidcraftMeshSchema, solidcraftStlSchema } from '#solidcraft.schemas.js';

const kernelId = 'solidcraft';

/** Version of upstream's TypeScript client in `@taucad/solidcraft-wasm`. */
const authoringVersion = '0.0.0';

/** Files that import SolidCraft Code claim `.tsx` ahead of other TSX kernels. */
export const solidcraftDetectPattern = /from\s+["']solidcraft(?:\/[\w-]+)?["']|@jsxImportSource\s+solidcraft\b/u;

/** What the kernel keeps for its worker's lifetime. */
type SolidcraftContext = { readonly engine: SolidcraftEngine };

class SolidcraftBuildError extends Error {
  public readonly issues: KernelIssue[];
  public constructor(issues: KernelIssue[]) {
    super(issues.map((issue) => issue.message).join('; '));
    this.issues = issues;
  }
}

/** The element a compiler message names, as `<box> (model.tsx:12)`. */
const namedElement = /\((?<file>[^()\s]+):(?<line>\d+)\)/u;

const locationOf = (message: string, nodes: readonly Node[]): ErrorLocation | undefined => {
  const named = namedElement.exec(message)?.groups;
  if (!named) {
    return undefined;
  }
  const pending = [...nodes];
  for (let node = pending.pop(); node; node = pending.pop()) {
    const { fileName, lineNumber, columnNumber } = node.source ?? {};
    if (fileName && lineNumber === Number(named['line']) && fileName.split('/').at(-1) === named['file']) {
      return { fileName, startLineNumber: lineNumber, startColumn: columnNumber ?? 1 };
    }
    pending.push(...node.children);
  }
  return undefined;
};

type ErrorContext = { sourceMap?: string; entryUrl?: string; nodes: readonly Node[] };

const formatError = (error: unknown, context: ErrorContext): KernelIssue => {
  const message = error instanceof Error ? error.message : String(error);
  const stackFrames = parseStackTrace(error, {
    classifyFrame: createFrameClassifier(),
    sourceMap: context.sourceMap,
    resolveSourcePath,
    lastEntryName: context.entryUrl,
  });
  const location =
    locationOf(message, context.nodes) ?? deriveLocationFromFrames(stackFrames, context.sourceMap, resolveSourcePath);
  return {
    message,
    code: 'RUNTIME',
    type: 'runtime',
    severity: 'error',
    stackFrames,
    ...(location ? { location } : {}),
    details: { producer: { kernelId } },
  };
};

const warning = (message: string): KernelIssue => ({
  message,
  code: 'RUNTIME',
  type: 'runtime',
  severity: 'warning',
  details: { producer: { kernelId } },
});

/**
 * Bundle and run a model file.
 * @param entryPath - The model's rooted path.
 * @param services - The kernel's services.
 * @param context - Receives what later errors need to point at the source.
 * @returns The module's exports.
 */
const loadModel = async (
  entryPath: string,
  services: KernelServices,
  context: ErrorContext,
): Promise<Readonly<Record<string, unknown>>> => {
  const path = toVmEntryPath(entryPath);
  const bundle = await services.bundler.bundle(entryPath);
  if (!bundle.success) {
    throw new SolidcraftBuildError(convertRawIssuesToKernelIssues(bundle.issues, path));
  }
  context.sourceMap = bundle.sourceMap;
  const executed = await services.execute(bundle.code);
  if (!executed.success) {
    throw new SolidcraftBuildError(convertRawIssuesToKernelIssues(executed.issues, path));
  }
  context.entryUrl = executed.entryUrl;
  return isRecordObject(executed.value) ? executed.value : {};
};

const issuesOf = (error: unknown, context: ErrorContext): KernelIssue[] =>
  error instanceof SolidcraftBuildError ? error.issues : [formatError(error, context)];

const isComponent = (value: unknown): value is (props: Record<string, unknown>) => unknown =>
  typeof value === 'function';

const registerModules = (services: KernelServices): void => {
  for (const module of [
    { name: 'solidcraft', exports: solidcraftModule },
    { name: 'solidcraft/jsx-runtime', exports: solidcraftJsxRuntime },
    { name: 'solidcraft/jsx-dev-runtime', exports: solidcraftJsxRuntime },
    // The classic JSX transform, used when a file names no JSX import source, calls `React.createElement`.
    { name: 'react', exports: solidcraftClassicJsx, globalName: 'React' },
  ]) {
    registerKernelModule(services, { ...module, version: authoringVersion });
  }
};

/**
 * `solidcraft` kernel capability: SolidCraft Code TSX models on SolidCraft's own engine (beta).
 * @public
 */
export const solidcraftKernel = defineKernel({
  id: kernelId,
  name: 'SolidcraftKernel',
  // 0.2.0: SolidCraft's own engine; the version keys cached entries.
  version: '0.2.0',
  extensions: ['tsx'],
  detectImport: solidcraftDetectPattern,
  builtinModuleNames: ['solidcraft', 'solidcraft/jsx-runtime', 'solidcraft/jsx-dev-runtime'],
  // Resolves through the bundler and reads model sources only as bundle output.
  sourceIdentity: 'bundle',
  views: {
    model: { title: 'Model', mimeType: 'model/gltf-binary', optionsSchema: solidcraftMeshSchema },
  },
  exports: {
    glb: {
      title: 'glTF binary',
      mimeType: 'model/gltf-binary',
      extension: 'glb',
      optionsSchema: solidcraftMeshSchema,
    },
    stl: { title: 'STL', mimeType: 'model/stl', extension: 'stl', optionsSchema: solidcraftStlSchema },
    step: { title: 'STEP', mimeType: 'application/step', extension: 'step' },
    // The engine's own OpenUSD: each body's exact surfaces beside its mesh, with its look.
    usdz: {
      title: 'OpenUSD',
      mimeType: 'model/vnd.usdz+zip',
      extension: 'usdz',
      optionsSchema: solidcraftMeshSchema,
    },
  },
  // Engine calls are synchronous; the kernel checks the signal between commands.
  cancellation: 'cooperative',

  async initialize(_options, services): Promise<SolidcraftContext> {
    const span = services.tracer.startSpan('solidcraft.wasm-init');
    try {
      registerModules(services);
      return { engine: await SolidcraftEngine.load(services) };
    } finally {
      span.end();
    }
  },

  async resolve({ entryPath }, services) {
    return services.bundler.resolveDependencies(entryPath);
  },

  async describe({ entryPath }, services) {
    const context: ErrorContext = { nodes: [] };
    try {
      const module = await loadModel(entryPath, services, context);
      const { defaults, schema } = describeParams(module['params']);
      return createKernelSuccess({
        parameters: createKernelParameterDeclaration(defaults, schema, {
          id: 'urn:taucad:solidcraft:parameters',
          name: 'SolidcraftParameters',
        }),
      });
    } catch (error) {
      return createKernelError(issuesOf(error, context));
    }
  },

  async evaluate({ entryPath, parameters }, services, { engine }) {
    const context: ErrorContext = { nodes: [] };
    const { signal, tracer } = services;
    try {
      const module = await loadModel(entryPath, services, context);
      const component = module['default'];
      if (!isComponent(component)) {
        throw new TypeError('A SolidCraft Code model exports its part as a default function component.');
      }
      const schema = parameterSchemaOf(module['params']);
      const known = Object.fromEntries(Object.entries(parameters).filter(([name]) => Object.hasOwn(schema, name)));
      // `model()` checks that it draws from the exported declaration itself, so pass that object on.
      const linked = link(
        { default: component, ...(isRecordObject(module['params']) ? { params: module['params'] } : {}) },
        known,
      );
      locateNodes(linked.nodes, context);
      context.nodes = linked.nodes;

      const span = tracer.startSpan('solidcraft.build', { phase: 'computingGeometry', stage: 'brep' });
      let fixed: readonly string[] = [];
      let handle: Design;
      try {
        handle = await engine.build(async (run) => {
          const session = {
            async run(command: string, commandParameters: Record<string, unknown>) {
              signal.throwIfAborted();
              return run(command, commandParameters);
            },
          };
          for (const [name, spec] of Object.entries(schema)) {
            const value = linked.values[name];
            if (typeof value === 'number') {
              // oxlint-disable-next-line no-await-in-loop -- the engine takes one command at a time, in order.
              await session.run('parameters.add', { name, ...parameterExpression(spec, value) });
            }
          }
          const compiler = new Compiler(session, schema);
          compiler.paramValues = linked.values;
          await compiler.document(linked.nodes);
          for (const { body, material } of compiler.report.parts) {
            const look = metalLook(body, material);
            if (look) {
              // oxlint-disable-next-line no-await-in-loop -- the engine takes one command at a time, in order.
              await session.run('appearance.assign', look);
            }
          }
          fixed = compiler.report.fixed;
        });
      } finally {
        span.end();
      }
      return { handle, issues: fixed.map((note) => warning(`Kept as a number: ${note}`)) };
    } catch (error) {
      if (signal.aborted) {
        throw error;
      }
      throw new SolidcraftBuildError(issuesOf(error, context));
    }
  },

  async render({ handle, options }, _services, { engine }) {
    return {
      content: engine.export(handle, {
        command: 'file.export',
        params: { path: 'model.glb', format: 'glb', quality: options.tessellation },
      }),
    };
  },

  async export(input, _services, { engine }) {
    const { exportId, handle } = input;
    switch (exportId) {
      case 'glb': {
        const content = engine.export(handle, {
          command: 'file.export',
          params: { path: 'model.glb', format: 'glb', quality: input.options.tessellation },
        });
        return { files: [createExportFile('glb', 'model.glb', content)] as const };
      }

      case 'stl': {
        const { binary, tessellation } = input.options;
        const content = engine.export(handle, {
          command: 'file.export_stl',
          params: { path: 'model.stl', quality: tessellation, ascii: !binary },
        });
        return { files: [createExportFile('stl', 'model', content)] as const };
      }

      case 'step': {
        const content = engine.export(handle, { command: 'file.export_step', params: { path: 'model.step' } });
        return { files: [createExportFile('step', 'model', content)] as const };
      }

      case 'usdz': {
        const content = engine.export(handle, {
          command: 'file.export',
          params: { path: 'model.usdz', format: 'usd', quality: input.options.tessellation },
        });
        return { files: [createExportFile('usdz', 'model', content)] as const };
      }

      default: {
        const unsupported: never = exportId;
        throw new Error(`Unsupported export format: ${String(unsupported)}`);
      }
    }
  },

  // A design is its commands, so a snapshot is the design itself and the engine rebuilds it on first use.
  serializeHandle: ({ handle }): Design => handle,
  deserializeHandle: ({ serialized }): Design => serialized,

  heapBytes: ({ engine }) => engine.heapBytes,
  observedHeapBytes: ({ engine }) => engine.heapBytes,
});
