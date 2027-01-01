/**
 * OpenRSCAD kernel for OpenSCAD-language models.
 *
 * @public
 * @module
 */

import type { ExportShape3DOutput, RenderOptions } from '@taulabs/openrscad-engine';
import type * as OpenRscadModule from '@taulabs/openrscad-engine';
import { z } from 'zod';
import { markClosedGlbMeshesSingleSided } from '@taucad/geometry-core';
import { createExportFile } from '@taucad/runtime/types';

import {
  createOpenrscadTessellationReport,
  openrscadTessellationSchema,
  resolveOpenrscadRequest,
  scriptOwnedResolution,
} from '#openrscad-tessellation.js';
import type {
  OpenrscadResolution,
  OpenrscadResolvedTessellation,
  OpenrscadTessellation,
} from '#openrscad-tessellation.js';
import { librariesVersion } from '#openrscad-libraries.js';
import { collectSourceBundle, describeSource, flattenParameters } from '#openrscad-source.js';
import { addOpenrscadTopology } from '#openrscad-topology.js';
import {
  asBuffer,
  assertRootedPath,
  createKernelLibraryTracer,
  defineKernel,
  defineLibraryTracePolicy,
  gltfExportConventionSchema,
} from '@taucad/runtime/kernel';
import type { KernelIssue, KernelLibraryTraceHandle } from '@taucad/runtime/kernel';

type OpenRscadBackend = typeof OpenRscadModule;

/**
 * Resident mesh bytes above which the engine's geometry cache is dropped before the next evaluation. The engine's
 * own cap is 256 MiB, and parameter edits of one model add every new parameter set's geometry to WASM memory that
 * never shrinks, so the kernel keeps it to what a few warm edits of a large model need.
 */
const geometryCacheByteCap = 64 * 1024 * 1024;

type OpenRscadContext = {
  /** The engine, behind the library tracer when tracing is on. */
  backend: OpenRscadBackend;
  libraryTrace: KernelLibraryTraceHandle<OpenRscadBackend>;
  entryPath: string | undefined;
};

/**
 * Library tracing for the engine: counts every call the kernel makes into it (`renderToGlb`, `exportShape3D`,
 * `cacheStats`, …) in an `openrscad.library.summary` span after each engine call. Only functions are wrapped; the
 * engine's results are plain data.
 */
const openrscadLibraryTracePolicy = defineLibraryTracePolicy({
  library: 'openrscad',
  spanPrefix: 'openrscad.library',
  summarySpanName: 'openrscad.library.summary',
  traceCall() {
    return { type: 'trace' };
  },
  shouldWrapValue(context) {
    return typeof context.value === 'function';
  },
});

/**
 * Render-time OpenSCAD tessellation options. Left out, previews use the `high` preset for whatever the script does
 * not set itself: a script's own `$fn`, `$fa` and `$fs` win over the default, never over a requested value.
 * @public
 */
export const openrscadRenderSchema = z.object({
  tessellation: openrscadTessellationSchema
    .optional()
    .meta({ default: 'high' })
    .describe("Tessellation quality for preview rendering; left out, the script's own $fn, $fa and $fs are kept"),
});

const exportTessellationSchema = z.object({
  tessellation: openrscadTessellationSchema
    .optional()
    .meta({ default: 'high' })
    .describe("Tessellation quality for mesh-based exports; left out, the script's own $fn, $fa and $fs are kept"),
});

/**
 * OpenRSCAD kernel options.
 * @public
 */
export const openrscadOptionsSchema = z.object({
  /** Engine call tracing mode (`openrscad.library.summary`); left out, tracing is off. */
  libraryTracing: z.enum(['off', 'summary', 'per-call']).optional(),
});

/** Native OpenRSCAD 3D export options; left out, mesh exports use the `high` preset where the script sets nothing. @public */
export const openrscadExportSchemas = {
  glb: exportTessellationSchema.extend(gltfExportConventionSchema.shape),
  '3mf': exportTessellationSchema,
} as const satisfies Record<string, z.ZodType>;

/** The script's own `$fn`, `$fa` and `$fs`: what evaluation runs at. */
const scriptResolution: OpenrscadResolution = {};

/**
 * A stable key for the special variables a run sets, whatever else the value carries.
 *
 * @param resolution - The `$fn`, `$fs` and `$fa` a run sets.
 * @returns A key that is equal for equal settings.
 */
const resolutionKey = ({ segments, linearTolerance, angularTolerance }: OpenrscadResolution): string =>
  JSON.stringify([segments ?? null, linearTolerance ?? null, angularTolerance ?? null]);

/** The preview GLB holds metres converted from the script's millimetres (the engine's default scale). */
const previewMetresToMillimetres = 1000;

/**
 * Bounding-box diagonal of a preview GLB in millimetres, read from the `POSITION` accessors' `min` and `max`.
 * Node transforms are not applied: OpenSCAD's GLB carries at most an axis swap, which keeps the diagonal.
 *
 * @param bytes - The preview GLB.
 * @returns The diagonal in millimetres, or `NaN` when the GLB has no positions.
 */
const glbDiagonal = (bytes: Uint8Array<ArrayBuffer>): number => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 20 || view.getUint32(0, true) !== 0x46_54_6c_67) {
    return Number.NaN;
  }
  const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + view.getUint32(12, true))));
  const gltf = glbPositionsSchema.safeParse(parsed);
  if (!gltf.success) {
    return Number.NaN;
  }
  const { accessors = [], meshes = [] } = gltf.data;
  const bounds = meshes
    .flatMap((mesh) => mesh.primitives)
    .flatMap((primitive) => {
      const accessor = accessors[primitive.attributes.POSITION ?? -1];
      return accessor?.min && accessor.max ? [{ min: accessor.min, max: accessor.max }] : [];
    });
  const extent = [0, 1, 2].map(
    (axis) =>
      Math.max(...bounds.map(({ max }) => max[axis] ?? Number.NaN)) -
      Math.min(...bounds.map(({ min }) => min[axis] ?? Number.NaN)),
  );
  const diagonal = Math.hypot(...extent);
  return Number.isFinite(diagonal) ? diagonal * previewMetresToMillimetres : Number.NaN;
};

const glbPositionsSchema = z.object({
  accessors: z.array(z.object({ min: z.array(z.number()).optional(), max: z.array(z.number()).optional() })).optional(),
  meshes: z
    .array(
      z.object({
        // eslint-disable-next-line @typescript-eslint/naming-convention -- glTF attribute semantic
        primitives: z.array(z.object({ attributes: z.object({ POSITION: z.number().int().optional() }) })),
      }),
    )
    .optional(),
});

type OpenRscadNativeHandle = {
  /** The plain GLB produced by evaluation; render never mutates this handle. */
  previewGlb?: Uint8Array<ArrayBuffer>;
  previewGlbTessellation?: string;
  /** Bounding-box diagonal in millimetres at the script's own resolution; presets scale with it. */
  diagonal?: number;
  source: string;
  files: Record<string, string>;
  binaryFiles: Record<string, Uint8Array<ArrayBuffer>>;
  parameters: Record<string, unknown>;
  entryPath: string;
  is2d: boolean;
  issues: KernelIssue[];
  /** Counts of the preview's separate parts. */
  stats: {
    triangleCount: number;
    vertexCount: number;
  };
};

const toOpenScadLiteral = (value: unknown): string => {
  if (value === undefined || value === null) {
    return 'undef';
  }
  if (typeof value === 'string' || Array.isArray(value)) {
    return JSON.stringify(value);
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  throw new TypeError(`Unsupported OpenSCAD parameter value type: ${typeof value}`);
};

const renderParameters = (
  parameters: Record<string, unknown>,
  tessellation: OpenrscadResolution,
): Record<string, string> => {
  const flattened = flattenParameters(parameters);
  const overrides: Record<string, number | undefined> = {
    $fn: tessellation.segments,
    $fa: tessellation.angularTolerance,
    $fs: tessellation.linearTolerance,
  };
  for (const [name, value] of Object.entries(overrides)) {
    if (value !== undefined && !(name in flattened)) {
      flattened[name] = value;
    }
  }
  return Object.fromEntries(Object.entries(flattened).map(([name, value]) => [name, toOpenScadLiteral(value)]));
};

const byteOffsetLocation = (source: string, fileName: string, byteOffset: number): KernelIssue['location'] => {
  if (byteOffset < 0) {
    return { fileName, startLineNumber: 1, startColumn: 1 };
  }
  const prefix = new TextDecoder().decode(new TextEncoder().encode(source).slice(0, byteOffset));
  const lines = prefix.split('\n');
  return {
    fileName,
    startLineNumber: lines.length,
    startColumn: (lines.at(-1)?.length ?? 0) + 1,
  };
};

const collectIssues = (result: ExportShape3DOutput, source: string, entryPath: string): KernelIssue[] => {
  const issues: KernelIssue[] = [];
  const seen = new Set<string>();
  const add = (issue: KernelIssue): void => {
    const key = `${issue.severity}\0${issue.message}`;
    if (!seen.has(key)) {
      seen.add(key);
      issues.push(issue);
    }
  };
  for (const diagnostic of result.diagnostics) {
    add({
      code: 'RUNTIME',
      message: diagnostic.message,
      severity: diagnostic.severity,
      type: 'compilation',
      location: byteOffsetLocation(source, entryPath, diagnostic.start),
    });
  }
  for (const [message, severity] of [
    [result.warnings, 'warning'],
    [result.geomErrors, 'error'],
  ] as const) {
    for (const line of message.split('\n').filter(Boolean)) {
      add({ code: 'RUNTIME', message: line, severity, type: 'kernel' });
    }
  }
  if (result.error) {
    add({
      code: 'RUNTIME',
      message: result.error,
      severity: 'error',
      type: 'kernel',
    });
  }
  return issues;
};

const requestOptions = <T extends Record<string, unknown>>(input: {
  files: Record<string, string>;
  binaryFiles: Record<string, Uint8Array<ArrayBuffer>>;
  parameters: Record<string, unknown>;
  tessellation: OpenrscadResolution;
  exportOptions: T;
}): T & RenderOptions => ({
  files: input.files,
  binaryFiles: input.binaryFiles,
  params: renderParameters(input.parameters, input.tessellation),
  ...input.exportOptions,
});

const assertExport = (result: ExportShape3DOutput): ExportShape3DOutput => {
  if (!result.ok) {
    throw new Error(result.error || 'OpenSCAD native export failed');
  }
  return result;
};

class OpenRscadExportError extends Error {
  public readonly issues: readonly KernelIssue[];
  public constructor(issues: readonly KernelIssue[]) {
    super(issues.map((issue) => issue.message).join('\n'));
    this.issues = issues;
  }
}

/** Engine version this kernel is authored against. @public */
const engineVersion = '0.11.0-beta.6';

/**
 * Build metadata for changes in this kernel's own meshing, which the engine release does not capture.
 * `tessellation1`: previews and exports mesh once, with no triangle budget (kernel budget program D1).
 */
const kernelMeshing = 'tessellation2';

/** Options for {@link createOpenrscadKernel}. @public */
export type CreateOpenrscadKernelOptions = {
  /**
   * Loads the engine module. The default is the bare
   * `@taulabs/openrscad-engine` specifier, and the *engine's* export map picks
   * the payload: browsers and bundlers get the WebAssembly build, a Node host
   * gets the N-API addon when a platform package matches it and the same
   * WebAssembly build when none does. That choice is invisible here, which is
   * what keeps this a `hostTarget: browser` package — no Node-only name is
   * ever spelled in this source.
   *
   * Override it only to bind a *different build of the same engine* (the
   * parity test rebuilds the wasm facade over `./node` this way). The artifacts
   * are held byte-identical by a per-release parity gate.
   */
  loadBackend?: () => Promise<OpenRscadBackend>;
  /**
   * Kernel version, and with it the runtime's build-cache namespace. It is the
   * *engine release* with this kernel's meshing as build metadata, not the backend: one release's addon and WebAssembly
   * build are byte-identical artifacts, gated per release, so they share one
   * cache key deliberately. Override this only for an engine build that is not
   * that release.
   */
  version?: string;
};

/* oxlint-disable typescript/explicit-module-boundary-types -- defineKernel's exact inferred contract is the public type; spelling it would restore the deleted ReturnType annotation. */
/**
 * Build an OpenRSCAD kernel over a chosen engine build.
 *
 * @param options - the engine loader and the kernel version to declare
 * @returns a kernel factory, ready to register with a runtime
 * @public
 */
export const createOpenrscadKernel = ({
  loadBackend = async () => import('@taulabs/openrscad-engine'),
  version = `${engineVersion}+${kernelMeshing}.${librariesVersion}`,
}: CreateOpenrscadKernelOptions = {}) =>
  defineKernel({
    id: 'openrscad',
    extensions: ['scad'],
    name: 'OpenRSCADKernel',
    version,
    optionsSchema: openrscadOptionsSchema,
    evaluateOptionsSchema: z.object({}),
    views: {
      model: {
        title: 'Model',
        mimeType: 'model/gltf-binary',
        optionsSchema: openrscadRenderSchema,
        content: ['includeEdges'],
      },
    },
    exports: {
      glb: {
        title: 'glTF binary',
        mimeType: 'model/gltf-binary',
        extension: 'glb',
        optionsSchema: openrscadExportSchemas.glb,
        content: ['includeEdges'],
      },
      '3mf': {
        title: '3D Manufacturing Format',
        mimeType: 'model/3mf',
        extension: '3mf',
        optionsSchema: openrscadExportSchemas['3mf'],
      },
    },

    async initialize(options, { logger, tracer }) {
      const backend = await loadBackend();
      // Which payload the engine's export map actually bound. A Node host that
      // no platform package covers still renders — through the WebAssembly
      // build — and this is the only place that says so, so it is logged once
      // per kernel context rather than left to be inferred from timings.
      logger.log(`OpenRSCAD engine backend: ${backend.backend}`);
      if (backend.backendCause !== undefined) {
        // The addon loader's failure chain, never flattened: it names every
        // candidate it tried. Debug level, and never thrown — the fallback is a
        // supported outcome, not an error.
        logger.debug('OpenRSCAD bound the WebAssembly build; the native addon did not load', {
          data: backend.backendCause,
        });
      }
      // A plain-object facade: the engine may be a module namespace, whose bindings a tracing proxy cannot replace.
      const libraryTrace = createKernelLibraryTracer<OpenRscadBackend>({
        library: { ...backend },
        tracer,
        mode: options.libraryTracing ?? 'off',
        policy: openrscadLibraryTracePolicy,
      });
      const context: OpenRscadContext = { backend: libraryTrace.tracedLibrary, libraryTrace, entryPath: undefined };
      return context;
    },

    async resolve({ entryPath }, { filesystem, logger }) {
      const bundle = await collectSourceBundle({
        entryPath,
        filesystem,
        logger,
      });
      return { resolved: bundle.resolved, unresolved: bundle.unresolved };
    },

    async describe({ entryPath }, { filesystem }, context) {
      try {
        return await describeSource({
          entryPath,
          source: await filesystem.readFile(entryPath, 'utf8'),
          extractParameters: context.backend.parameters,
          identity: { id: 'urn:taucad:openrscad:parameters', name: 'OpenRscadParameters' },
        });
      } finally {
        context.libraryTrace.emitSummary();
      }
    },

    async evaluate({ entryPath, parameters }, { filesystem, logger, tracer }, context) {
      const normalizedEntryPath = assertRootedPath(entryPath);
      const { bytes: cachedBytes } = await context.backend.cacheStats();
      if (context.entryPath !== normalizedEntryPath || cachedBytes > geometryCacheByteCap) {
        await context.backend.clearCache();
        context.entryPath = normalizedEntryPath;
      }
      const bundle = await collectSourceBundle({
        entryPath,
        filesystem,
        logger,
      });
      const includeEdges = false;
      // `measure: false` here and in `render`: nothing in a view shows the volume or area, and fusing every part to find
      // them was most of a slider change on a model of many parts.
      const span = tracer.startSpan('openrscad.export-3d', {
        phase: 'computingGeometry',
        includeEdges,
      });
      let result: ExportShape3DOutput;
      try {
        result = assertExport(
          await context.backend.renderToGlb(
            bundle.source,
            requestOptions({
              files: bundle.files,
              binaryFiles: bundle.binaryFiles,
              parameters,
              tessellation: scriptResolution,
              exportOptions: {
                includeEdges,
                measure: false,
              },
            }),
          ),
        );
      } finally {
        context.libraryTrace.emitSummary();
        span.end();
      }
      if (result.echo) {
        logger.debug(result.echo);
      }
      const issues = collectIssues(result, bundle.source, normalizedEntryPath);
      const preview = addOpenrscadTopology(await markClosedGlbMeshesSingleSided(asBuffer(result.bytes)));
      const nativeHandle: OpenRscadNativeHandle = {
        previewGlb: preview,
        previewGlbTessellation: resolutionKey(scriptResolution),
        diagonal: glbDiagonal(preview),
        source: bundle.source,
        files: bundle.files,
        binaryFiles: bundle.binaryFiles,
        parameters,
        entryPath: normalizedEntryPath,
        is2d: result.is2d,
        issues,
        stats: {
          triangleCount: result.triangleCount,
          vertexCount: result.vertexCount,
        },
      };
      return {
        handle: nativeHandle,
        issues,
      };
    },

    async render({ handle: nativeHandle, options, content }, { tracer }, context) {
      const includeEdges = content?.includeEdges === true;
      const started = performance.now();
      const requested = resolveOpenrscadRequest({
        tessellation: options.tessellation,
        laneDefault: 'high',
        diagonal: nativeHandle.diagonal ?? Number.NaN,
        owned: scriptOwnedResolution([nativeHandle.source, ...Object.values(nativeHandle.files)]),
      });
      const meshAt = async (
        resolution: OpenrscadResolution,
      ): Promise<{ content: Uint8Array<ArrayBuffer>; issues: KernelIssue[]; triangles: number; vertices: number }> => {
        const rendered =
          !includeEdges && nativeHandle.previewGlbTessellation === resolutionKey(resolution) && nativeHandle.previewGlb;
        if (rendered) {
          return {
            content: rendered,
            issues: nativeHandle.issues,
            triangles: nativeHandle.stats.triangleCount,
            vertices: nativeHandle.stats.vertexCount,
          };
        }
        const span = tracer.startSpan(includeEdges ? 'openrscad.export-3d-edges' : 'openrscad.export-3d-plain', {
          phase: 'serializingGeometry',
        });
        let result: ExportShape3DOutput;
        try {
          result = assertExport(
            await context.backend.renderToGlb(
              nativeHandle.source,
              requestOptions({
                files: nativeHandle.files,
                binaryFiles: nativeHandle.binaryFiles,
                parameters: nativeHandle.parameters,
                tessellation: resolution,
                exportOptions: {
                  includeEdges,
                  measure: false,
                },
              }),
            ),
          );
        } finally {
          context.libraryTrace.emitSummary();
          span.end();
        }
        return {
          content: addOpenrscadTopology(await markClosedGlbMeshesSingleSided(asBuffer(result.bytes))),
          issues: collectIssues(result, nativeHandle.source, nativeHandle.entryPath),
          triangles: result.triangleCount,
          vertices: result.vertexCount,
        };
      };
      // One OpenSCAD run at the requested values: nothing coarsens a mesh (no triangle budget).
      const result = await meshAt(requested);
      const tessellation = createOpenrscadTessellationReport({
        requested,
        triangles: result.triangles,
        vertices: result.vertices,
        elapsed: performance.now() - started,
      });
      return { content: result.content, tessellation, issues: result.issues };
    },

    async export(input, { tracer }, context) {
      const { exportId: format, handle: nativeHandle } = input;
      const resolve = (tessellation: OpenrscadTessellation | undefined): OpenrscadResolvedTessellation =>
        resolveOpenrscadRequest({
          tessellation,
          laneDefault: 'high',
          diagonal: nativeHandle.diagonal ?? Number.NaN,
          owned: scriptOwnedResolution([nativeHandle.source, ...Object.values(nativeHandle.files)]),
        });
      const exportNative = async (
        format: '3mf' | 'glb',
        exportArtifact: () => Promise<ExportShape3DOutput>,
      ): Promise<ExportShape3DOutput> => {
        const span = tracer.startSpan(`openrscad.export-${format}`, {
          phase: 'serializingGeometry',
        });
        try {
          return await exportArtifact();
        } finally {
          context.libraryTrace.emitSummary();
          span.end();
        }
      };
      const checked = (result: ExportShape3DOutput): KernelIssue[] => {
        const issues = collectIssues(result, nativeHandle.source, nativeHandle.entryPath);
        if (!result.ok) {
          throw new OpenRscadExportError(issues);
        }
        return issues;
      };
      switch (format) {
        case 'glb': {
          const { content, options } = input;
          const requested = resolve(options.tessellation);
          const result = await exportNative('glb', async () =>
            context.backend.exportShape3D(
              nativeHandle.source,
              'glb',
              requestOptions({
                files: nativeHandle.files,
                binaryFiles: nativeHandle.binaryFiles,
                parameters: nativeHandle.parameters,
                tessellation: requested,
                exportOptions: {
                  includeEdges: content?.includeEdges === true,
                  sourceUnitToMeters: options.unit.length === 'millimeter' ? 1 : 0.001,
                  coordinateSystem: options.coordinateSystem,
                },
              }),
            ),
          );
          const issues = checked(result);
          // Explorer and a downloaded GLB read the same module components.
          return {
            files: [createExportFile('glb', 'model.glb', addOpenrscadTopology(asBuffer(result.bytes)))],
            issues,
          };
        }
        case '3mf': {
          const { options } = input;
          const requested = resolve(options.tessellation);
          const result = await exportNative('3mf', async () =>
            context.backend.exportShape3D(
              nativeHandle.source,
              '3mf',
              requestOptions({
                files: nativeHandle.files,
                binaryFiles: nativeHandle.binaryFiles,
                parameters: nativeHandle.parameters,
                tessellation: requested,
                exportOptions: {},
              }),
            ),
          );
          const issues = checked(result);
          return { files: [createExportFile('3mf', 'model.3mf', asBuffer(result.bytes))], issues };
        }
        default: {
          const exhaustive: never = format;
          throw new OpenRscadExportError([
            {
              message: `Export format '${String(exhaustive)}' is not supported by OpenSCAD.`,
              code: 'KERNEL_CAPABILITY_MISSING',
              type: 'runtime',
              severity: 'error',
            },
          ]);
        }
      }
    },

    async onDispose(context) {
      await context.backend.clearCache();
    },
  });
/* oxlint-enable typescript/explicit-module-boundary-types */

/** OpenRSCAD WebAssembly kernel plugin. @public */
export const openrscadKernel = createOpenrscadKernel();
