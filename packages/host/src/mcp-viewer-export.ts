/**
 * The viewer page's Export pane, server half (agent plugin viewer parity blueprint V9).
 *
 * The page has no kernel: it exports through `export_model`, which writes under `.tau/artifacts`. This module answers
 * the three things `export_model` does not: which formats the entry's kernel offers with their option and content
 * schemas (the same capability routes the Tau app reads from its in-browser runtime), copying finished artifacts into
 * the project's `exports/` folder so they are real deliverables, and reading an artifact's bytes in ranges for a
 * browser download on the loopback page. Every path is checked against the project folder: artifacts are read only from
 * `.tau/artifacts`, and deliverables are written only under `exports/`.
 */

import { copyFile, mkdir, stat } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve as resolvePath, sep } from 'node:path';

import { z } from 'zod';

import type { TauMcpViewerFailure } from '@taucad/mcp';
import type { ExportOffer, RuntimeContentInput } from '@taucad/runtime';
import type { JSONSchema7 } from '@taucad/runtime/types';
import { tauViewerReadEncodings, tauViewerReadLimit } from '@taucad/mcp/viewer-protocol';
import type { TauViewerReadResult } from '@taucad/mcp/viewer-protocol';

import { readModelRange } from '#mcp-viewer-read.js';
import { viewerModelIdSchema } from '@taucad/mcp';

/** Tool names the page calls; every one is app-only (`visibility: ['app']`). */
export const viewerExportToolName = {
  /** The entry's export formats and their option schemas. */
  formats: 'app_export_formats',
  /** Copy finished artifacts into the project's `exports/`. */
  save: 'app_save_export',
  /** Read a byte range of a finished artifact, for a download. */
  readArtifact: 'app_read_artifact',
} as const;

/** The project folder deliverables go to. */
const exportsFolder = 'exports';

/** The folder `export_model` writes artifacts to. */
const artifactsFolder = '.tau/artifacts';

const shownModelNote = 'The shown model the page names; the server finds the project folder from it.';

/** Input of `app_export_formats`. */
export const viewerExportFormatsInputSchema = z
  .object({
    modelId: viewerModelIdSchema.optional().describe(shownModelNote),
    targetFile: z.string().min(1).describe('Project-relative CAD source file.'),
  })
  .strict();

/** Input of `app_save_export`. */
export const viewerSaveExportInputSchema = z
  .object({
    modelId: viewerModelIdSchema.optional().describe(shownModelNote),
    directory: z.string().min(1).describe('Project folder under exports/, such as exports or exports/stl.'),
    files: z
      .array(
        z
          .object({
            artifactPath: z.string().min(1).describe('A file export_model wrote under .tau/artifacts/.'),
            name: z.string().min(1).describe('The relative name export_model gave the file.'),
          })
          .strict(),
      )
      .min(1),
  })
  .strict();

/** Input of `app_read_artifact`. */
export const viewerReadArtifactInputSchema = z
  .object({
    modelId: viewerModelIdSchema.optional().describe(shownModelNote),
    artifactPath: z.string().min(1).describe('A file export_model wrote under .tau/artifacts/.'),
    offset: z.number().int().nonnegative(),
    length: z.number().int().positive(),
    encodings: z
      .array(z.enum(tauViewerReadEncodings))
      .max(4)
      .optional()
      .describe('Encodings the page can undo; the server uses one only when it makes the reply smaller.'),
  })
  .strict();

/** One option schema and its defaults, as a route publishes them. */
export type ViewerExportSchema = Readonly<{
  schema: Readonly<Record<string, unknown>>;
  defaults: Record<string, unknown>;
}>;

/**
 * One format the entry's kernel offers, reduced to its best route, or one export of an extension that several of the
 * entry's exports write (a board's bill of materials and pick-and-place file are both CSV), which carries its
 * `exportId` and `title` and is exported by that ID.
 */
export type ViewerExportFormat = Readonly<{
  format: string;
  /** The export's ID, set when the extension alone is ambiguous or names another export; `export_model` takes it as `to`. */
  exportId?: string;
  /** That export's title, set with `exportId`. */
  title?: string;
  fidelity: 'brep' | 'mesh';
  /** Whether the kernel writes the format itself rather than through a transcoder. */
  direct: boolean;
  /** `kernel` or `kernel+transcoder`. */
  provider: string;
  /** Framework content the route can carry, such as `includeTopology`. `export_model` passes these as `content`. */
  content?: ViewerExportSchema;
  /** The route's own options, when it declares any. `export_model` passes these as `options`. */
  exportOptions?: ViewerExportSchema;
}>;

/** Result of `app_export_formats`. */
export type ViewerExportFormatsResult = Readonly<{
  kernelId: string;
  formats: ViewerExportFormat[];
}>;

/** Result of `app_save_export`. */
export type ViewerSaveExportResult = Readonly<{
  files: Array<Readonly<{ path: string; byteLength: number }>>;
}>;

/** One export route of the runtime's capability manifest, as far as listing needs it. */
export type ViewerExportRoute = Readonly<{
  targetFormat: string;
  kernelId: string;
  transcoderId?: string | undefined;
  fidelity: 'brep' | 'mesh';
  exportOptions: Readonly<{ schema: JSONSchema7; defaults: unknown }>;
  /** The framework content the route can carry, such as `includeTopology`; absent when it carries none. */
  content?: Readonly<{ schema: JSONSchema7 }> | undefined;
  /** The format the transcoder reads, for a transcoded route. */
  sourceFormat?: string | undefined;
}>;

/** One export the entry's evaluation offers, as far as listing needs it; the runtime's `ExportOffer` satisfies it. */
export type ViewerExportOffer = Pick<ExportOffer, 'id' | 'title' | 'extension' | 'options' | 'content'>;

/** The part of the project runtime listing needs; the project's `RuntimeClient` satisfies it. */
export type ViewerExportRuntime = Readonly<{
  capabilities: Readonly<{ routes: readonly ViewerExportRoute[] }> | undefined;
  /** The route the runtime takes for a format (`RuntimeClient.bestRouteFor`): BREP before mesh, direct before transcoded. */
  bestRouteFor(
    format: string,
    options?: { kernelId?: string; content?: RuntimeContentInput },
  ): ViewerExportRoute | undefined;
  connect(): Promise<void>;
  describe(input: {
    source: { path: string };
    signal?: AbortSignal;
  }): Promise<Readonly<{ kernelId?: string | undefined }>>;
  /** Opens the entry once, for the exports its evaluation offers. */
  open(input: { source: { path: string }; watch: false; signal?: AbortSignal }): Readonly<{
    evaluation(options?: { signal?: AbortSignal }): Promise<
      Readonly<
        | {
            superseded: false;
            evaluation: Readonly<{ success: true; exports: readonly ViewerExportOffer[] } | { success: false }>;
          }
        | { superseded: true }
      >
    >;
    close(): void;
  }>;
}>;

/** What {@link createMcpViewerExport} needs from the server. */
export type McpViewerExportOptions = Readonly<{
  /** The runtime the registry's `export_model` uses for this project folder. */
  runtimeFor(root: string): Promise<ViewerExportRuntime>;
}>;

/** The page's export handlers, each given the project folder its call resolved to. */
export type McpViewerExport = Readonly<{
  formats(
    root: string,
    input: z.infer<typeof viewerExportFormatsInputSchema>,
    signal?: AbortSignal,
  ): Promise<ViewerExportFormatsResult | TauMcpViewerFailure>;
  save(
    root: string,
    input: z.infer<typeof viewerSaveExportInputSchema>,
  ): Promise<ViewerSaveExportResult | TauMcpViewerFailure>;
  readArtifact(
    root: string,
    input: z.infer<typeof viewerReadArtifactInputSchema>,
  ): Promise<TauViewerReadResult | TauMcpViewerFailure>;
}>;

const failure = (errorCode: string, message: string): TauMcpViewerFailure => ({
  errorCode,
  message,
});

/**
 * An absolute path under `base`, or `undefined` when it leaves it.
 *
 * @param base - The absolute folder the path must stay in.
 * @param path - Relative to `from`.
 * @param options - Where the path is relative to (default `base`), and whether `base` itself is admitted.
 * @returns The absolute path.
 */
const within = (
  base: string,
  path: string,
  { from = base, orSelf = false }: Readonly<{ from?: string; orSelf?: boolean }> = {},
): string | undefined => {
  if (isAbsolute(path)) {
    return undefined;
  }
  const absolute = resolvePath(from, path);
  const fromBase = relative(base, absolute);
  if (fromBase === '') {
    return orSelf ? absolute : undefined;
  }
  return fromBase.startsWith('..') || isAbsolute(fromBase) ? undefined : absolute;
};

const posix = (path: string): string => path.split(sep).join('/');

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const schemaOf = (capability: Readonly<{ schema: JSONSchema7; defaults?: unknown }>): ViewerExportSchema => ({
  schema: { ...capability.schema },
  defaults: isRecord(capability.defaults) ? { ...capability.defaults } : {},
});

/**
 * Whether the evaluation's exports can serve a route: a direct route needs an export of its format, a transcoded one an
 * export of its source format. Without the exports every route is servable.
 *
 * @param route - The route.
 * @param exports - The evaluation's exports.
 * @returns Whether the runtime can take the route for this evaluation.
 */
const isServable = (route: ViewerExportRoute, exports: readonly ViewerExportOffer[] | undefined): boolean => {
  const source = route.transcoderId === undefined ? route.targetFormat : (route.sourceFormat ?? route.targetFormat);
  return exports === undefined || exports.some(({ extension }) => extension === source);
};

/**
 * The route the runtime takes for a format when the evaluation can serve it, else the first route in manifest order the
 * evaluation can serve: a kernel that declares STL and GLB but writes only GLB this time still reaches STL through its
 * GLB → STL transcoder, as the runtime does.
 *
 * @param runtime - The project's runtime.
 * @param target - The format and its kernel.
 * @param exports - The evaluation's exports; without them the runtime's own choice.
 * @returns The route, or `undefined` when none is available.
 */
const servedRoute = (
  runtime: Pick<ViewerExportRuntime, 'capabilities' | 'bestRouteFor'>,
  { format, kernelId }: Readonly<{ format: string; kernelId: string }>,
  exports: readonly ViewerExportOffer[] | undefined,
): ViewerExportRoute | undefined => {
  const best = runtime.bestRouteFor(format, { kernelId });
  if (best === undefined || isServable(best, exports)) {
    return best;
  }
  return runtime.capabilities?.routes.find(
    (route) => route.targetFormat === format && route.kernelId === kernelId && isServable(route, exports),
  );
};

/**
 * The formats one kernel offers, each on the route the runtime takes for it (`bestRouteFor`), sorted by format: the
 * list the Tau app derives from the same manifest in the browser (`deriveAvailableFormats` in files-ui).
 *
 * With the evaluation's `exports`, each format is listed on a route they can serve, a transcoded one when no offered
 * export writes the format itself, and a format no route reaches from an offered export is left out; an extension that
 * several exports write is listed once per export, by its export ID and title, with that export's own options and
 * content; and an extension that is also another export's ID is listed by its export's ID, because the
 * runtime resolves a target as an export ID before an extension. Every entry's target (`exportId`, else `format`) is
 * then distinct.
 *
 * @param runtime - The project's runtime.
 * @param kernelId - The entry's kernel.
 * @param exports - The entry's evaluated exports; without them every route is listed by extension.
 * @returns One entry per format the kernel reaches, or per export of a shared extension, sorted by format name.
 */
export const listKernelExportFormats = (
  runtime: Pick<ViewerExportRuntime, 'capabilities' | 'bestRouteFor'>,
  kernelId: string,
  exports?: readonly ViewerExportOffer[],
): ViewerExportFormat[] => {
  const formats = new Set(
    (runtime.capabilities?.routes ?? [])
      .filter((route) => route.kernelId === kernelId)
      .map(({ targetFormat }) => targetFormat),
  );
  const exportIds = new Set(exports?.map(({ id }) => id));
  return [...formats]
    .toSorted((left, right) => left.localeCompare(right))
    .flatMap((format): ViewerExportFormat[] => {
      const offers = exports?.filter(({ extension }) => extension === format) ?? [];
      const route = servedRoute(runtime, { format, kernelId }, exports);
      if (route === undefined) {
        return [];
      }
      const { transcoderId, exportOptions, content } = route;
      const byId = offers.length > 1 || (offers.length === 1 && exportIds.has(format) && offers[0]?.id !== format);
      if (byId) {
        return offers
          .toSorted((left, right) => left.id.localeCompare(right.id))
          .map((offer) => ({
            format,
            exportId: offer.id,
            title: offer.title,
            fidelity: route.fidelity,
            direct: true,
            provider: route.kernelId,
            // Each export's own content: a sibling of the same extension can take fields this one refuses.
            ...(offer.content === undefined ? {} : { content: schemaOf(offer.content) }),
            ...(offer.options !== undefined && Object.keys(offer.options.schema).length > 0
              ? { exportOptions: schemaOf(offer.options) }
              : {}),
          }));
      }
      // A transcoded extension that is also an export's ID names that export at the runtime.
      if (exports !== undefined && offers.length === 0 && exportIds.has(format)) {
        return [];
      }
      return [
        {
          format,
          fidelity: route.fidelity,
          direct: transcoderId === undefined,
          provider: transcoderId === undefined ? route.kernelId : `${route.kernelId}+${transcoderId}`,
          ...(content === undefined ? {} : { content: schemaOf(content) }),
          ...(Object.keys(exportOptions.schema).length > 0 ? { exportOptions: schemaOf(exportOptions) } : {}),
        },
      ];
    });
};

/**
 * The exports the entry's evaluation offers, or `undefined` when it does not evaluate: the listing then falls back to
 * every route, and `export_model` reports the failure.
 *
 * @param runtime - The project's runtime.
 * @param targetFile - Project-relative CAD source file.
 * @param signal - Cancels the evaluation.
 * @returns The offered exports.
 */
const offeredExports = async (
  runtime: ViewerExportRuntime,
  targetFile: string,
  signal: AbortSignal | undefined,
): Promise<readonly ViewerExportOffer[] | undefined> => {
  const document = runtime.open({
    source: { path: targetFile },
    watch: false,
    ...(signal ? { signal } : {}),
  });
  try {
    const outcome = await document.evaluation(signal ? { signal } : undefined);
    return !outcome.superseded && outcome.evaluation.success ? outcome.evaluation.exports : undefined;
  } finally {
    document.close();
  }
};

/**
 * The kernel the runtime resolves an entry to.
 *
 * @param runtime - The project's runtime.
 * @param targetFile - Project-relative CAD source file.
 * @param signal - Cancels the description.
 * @returns The kernel, or `undefined` when no kernel takes the file.
 */
const kernelOf = async (
  runtime: ViewerExportRuntime,
  targetFile: string,
  signal: AbortSignal | undefined,
): Promise<string | undefined> => {
  await runtime.connect();
  const { kernelId } = await runtime.describe({
    source: { path: targetFile },
    ...(signal ? { signal } : {}),
  });
  return kernelId;
};

/**
 * Create the page's export handlers.
 *
 * @param options - How to reach the project's runtime.
 * @returns The handlers.
 */
export const createMcpViewerExport = (options: McpViewerExportOptions): McpViewerExport => ({
  async formats(root, { targetFile }, signal) {
    if (within(root, targetFile) === undefined) {
      return failure('PATH_OUTSIDE_PROJECT', `${targetFile} is outside the project ${root}.`);
    }
    try {
      const runtime = await options.runtimeFor(root);
      const kernelId = await kernelOf(runtime, targetFile, signal);
      if (kernelId === undefined) {
        return failure('NO_KERNEL', `No kernel exports ${targetFile}.`);
      }
      return {
        kernelId,
        formats: listKernelExportFormats(runtime, kernelId, await offeredExports(runtime, targetFile, signal)),
      };
    } catch (error) {
      return failure('FORMATS_UNAVAILABLE', error instanceof Error ? error.message : String(error));
    }
  },

  async save(root, { directory, files }) {
    const folder = within(resolvePath(root, exportsFolder), directory, {
      from: root,
      orSelf: true,
    });
    if (folder === undefined) {
      return failure('PATH_OUTSIDE_EXPORTS', `${directory} is not under ${exportsFolder}/.`);
    }
    const copies: Array<{ from: string; to: string }> = [];
    for (const { artifactPath, name } of files) {
      const from = within(resolvePath(root, artifactsFolder), artifactPath, {
        from: root,
      });
      if (from === undefined) {
        return failure('NOT_AN_ARTIFACT', `${artifactPath} is not under ${artifactsFolder}/.`);
      }
      const to = within(folder, name);
      if (to === undefined) {
        return failure('PATH_OUTSIDE_EXPORTS', `${name} leaves ${directory}.`);
      }
      copies.push({ from, to });
    }
    const saved: Array<{ path: string; byteLength: number }> = [];
    try {
      for (const { from, to } of copies) {
        // oxlint-disable-next-line no-await-in-loop -- one file at a time, so a failure names the file it stopped at.
        await mkdir(dirname(to), { recursive: true });
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await copyFile(from, to);
        // oxlint-disable-next-line no-await-in-loop -- as above.
        const { size } = await stat(to);
        saved.push({ path: posix(relative(root, to)), byteLength: size });
      }
    } catch (error) {
      return failure('SAVE_FAILED', error instanceof Error ? error.message : String(error));
    }
    return { files: saved };
  },

  async readArtifact(root, { artifactPath, offset, length, encodings }) {
    const absolutePath = within(resolvePath(root, artifactsFolder), artifactPath, { from: root });
    if (absolutePath === undefined) {
      return failure('NOT_AN_ARTIFACT', `${artifactPath} is not under ${artifactsFolder}/.`);
    }
    const stats = await stat(absolutePath).catch(() => undefined);
    if (stats?.isFile() !== true) {
      return failure('NOT_FOUND', `${artifactPath} does not exist.`);
    }
    const result = await readModelRange({
      absolutePath,
      identity: { size: stats.size, mtimeMs: stats.mtimeMs, ino: stats.ino },
      offset,
      length: Math.min(length, tauViewerReadLimit),
      encodings,
    });
    return 'refused' in result ? failure('ARTIFACT_CHANGED', `${artifactPath} changed while it was read.`) : result;
  },
});
