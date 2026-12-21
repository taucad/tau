import type {
  ExportOffer,
  ExportResult,
  ExportRoute,
  RuntimeClient,
  RuntimeContentInput,
  RuntimeDocument,
} from '@taucad/runtime';
import type { FileExtension } from '@taucad/types';
import { fileExtensions, formatConfigurations } from '@taucad/types/constants';

export type FormatEntry = {
  format: FileExtension;
  fidelity: ExportRoute['fidelity'];
  direct: boolean;
  /**
   * The kernel's export ID, set only when several of the evaluation's exports write this extension: the entry then
   * stands for that one export, and exporting it asks for the ID, since the extension alone is ambiguous.
   */
  exportId?: string;
  /** The export declaration's title, set with `exportId`. */
  title?: string;
  /** The export declaration's option schema and defaults, set with `exportId` when it declares options. */
  options?: ExportOffer['options'];
};

/**
 * What a format entry exports: the export ID when it names one, else its extension. It is unique within one list from
 * {@link deriveAvailableFormats}, so it keys the entry and is the target `document.export` takes.
 *
 * @param entry - The format entry.
 * @returns The export target.
 */
export const exportTargetOf = (entry: Pick<FormatEntry, 'format' | 'exportId'>): string =>
  entry.exportId ?? entry.format;

/**
 * The entry's name as a menu shows it: `Bill of materials (.csv)` for an export ID, `CSV` for an extension.
 *
 * @param entry - The format entry.
 * @returns The label.
 */
export const exportTargetLabel = (entry: Pick<FormatEntry, 'format' | 'exportId' | 'title'>): string =>
  entry.exportId === undefined ? entry.format.toUpperCase() : `${entry.title ?? entry.exportId} (.${entry.format})`;

export type AppRuntimeExportRoute = NonNullable<ReturnType<RuntimeClient['bestRouteFor']>>;

/**
 * Narrow a dynamic file extension and runtime-reported kernel id through the
 * capabilities manifest before exporting from its committed document.
 */
export function bestRouteForActiveKernel(
  client: RuntimeClient,
  format: FileExtension,
  activeKernelId?: string,
): AppRuntimeExportRoute | undefined {
  const candidate = client.capabilities?.routes.find(
    (route) => route.targetFormat === format && (!activeKernelId || route.kernelId === activeKernelId),
  );
  return candidate ? client.bestRouteFor(candidate.targetFormat, { kernelId: candidate.kernelId }) : undefined;
}

/**
 * Whether the evaluation's exports can serve a route: a direct route needs an export of its format, a transcoded one an
 * export of its source format.
 *
 * @param route - The route.
 * @param exports - The evaluation's exports.
 * @returns Whether the runtime can take the route for this evaluation.
 */
const isServable = (
  route: Pick<ExportRoute, 'targetFormat' | 'sourceFormat' | 'transcoderId'>,
  exports: readonly ExportOffer[],
): boolean => {
  const source = route.transcoderId === undefined ? route.targetFormat : route.sourceFormat;
  return exports.some((offer) => offer.extension === source);
};

/**
 * The route an export takes for the current evaluation: `best` (from {@link bestRouteForActiveKernel}) when the
 * evaluation can serve it, else the first route of its format and kernel, in manifest order, that it can serve. A kernel
 * that declares STL and GLB but whose build wrote only a GLB still reaches STL through its GLB → STL transcoder, as the
 * runtime does; use this route's options, content and provider, not the unavailable direct route's.
 *
 * @param client - The runtime client.
 * @param best - The best route for the format on the active kernel.
 * @param exports - The evaluation's exports; without them `best`.
 * @returns The route, or `undefined` when none is available.
 */
export function routeForEvaluation(
  client: RuntimeClient,
  best: AppRuntimeExportRoute | undefined,
  exports: readonly ExportOffer[] | undefined,
): AppRuntimeExportRoute | undefined {
  if (best === undefined || exports === undefined || isServable(best, exports)) {
    return best;
  }
  return client.capabilities?.routes.find(
    (route) =>
      route.targetFormat === best.targetFormat && route.kernelId === best.kernelId && isServable(route, exports),
  );
}

/**
 * Export options produced by runtime JSON Schema forms are runtime-validated
 * against the selected route by the document. This is the app boundary for
 * dynamic form values whose schema is discovered at runtime.
 */
export type RuntimeValidatedExportInput = {
  readonly signal?: AbortSignal;
  readonly content?: RuntimeContentInput;
  readonly options?: Record<string, unknown>;
};

export async function exportDocumentWithValidatedInput(
  document: RuntimeDocument,
  route: AppRuntimeExportRoute,
  input: RuntimeValidatedExportInput = {},
): Promise<ExportResult> {
  return document.export(route.targetFormat, input);
}

/**
 * Export one of the evaluation's exports by its ID, for an extension several exports share. The ID came from the
 * document's own evaluation, so the runtime validates it and its options as it does an extension's.
 *
 * @param document - The document that offered the export.
 * @param exportId - The export's ID.
 * @param input - Options, content and signal.
 * @returns The export result.
 */
export async function exportDocumentByIdWithValidatedInput(
  document: RuntimeDocument,
  exportId: string,
  input: RuntimeValidatedExportInput = {},
): Promise<ExportResult> {
  return document.export(exportId, input);
}

const isCatalogFormat = (value: string): value is FileExtension => fileExtensions.some((format) => format === value);

/**
 * One entry per export that writes `format`, each carrying its export ID and title, so it is exported by ID.
 *
 * @param base - The format and its best route's fidelity.
 * @param offers - The exports that write the format.
 * @returns The entries.
 */
const entriesById = (base: Pick<FormatEntry, 'format' | 'fidelity'>, offers: readonly ExportOffer[]): FormatEntry[] =>
  offers.map((offer) => ({
    ...base,
    direct: true,
    exportId: offer.id,
    title: offer.title,
    ...(offer.options === undefined ? {} : { options: offer.options }),
  }));

/**
 * Derive the list of available export formats for a given kernel from the
 * runtime client's capabilities manifest.
 *
 * Each format is reduced to the "best" route (BREP > mesh, direct > transcoded)
 * via `bestRouteFor`. Formats whose best route is on a different kernel are
 * excluded so the list reflects only routes the active kernel can serve.
 *
 * `exports` is the current evaluation's export list. When it is given, each format is reduced to a route the evaluation
 * can serve ({@link routeForEvaluation}), and a format no offered export reaches, directly or as a transcoder source, is
 * left out (a circuit without a board offers no Gerber zip). An extension
 * that several exports write (a board's bill of materials and its pick-and-place file are both CSV) becomes one entry
 * per export, each carrying its export ID and title, because exporting the bare extension is ambiguous. An extension
 * that is also another export's ID is listed by its export's own ID, since the runtime resolves a target as an export
 * ID before an extension: every entry's {@link exportTargetOf} is then distinct, and a transcoded extension that an
 * export ID shadows is left out, as the runtime could not reach it. When `exports` is `undefined`, every route is
 * listed by extension.
 */
export function deriveAvailableFormats(
  client: RuntimeClient | undefined,
  activeKernelId: string | undefined,
  exports?: readonly ExportOffer[],
): FormatEntry[] {
  const manifest = client?.capabilities;
  if (!client || !manifest || !activeKernelId) {
    return [];
  }

  const targetFormats = new Set<FileExtension>();
  for (const route of manifest.routes) {
    if (isCatalogFormat(route.targetFormat)) {
      targetFormats.add(route.targetFormat);
    }
  }
  const exportIds = new Set(exports?.map((offer) => offer.id));

  const formats: FormatEntry[] = [];
  for (const format of targetFormats) {
    const route = routeForEvaluation(client, bestRouteForActiveKernel(client, format, activeKernelId), exports);
    if (!route || route.kernelId !== activeKernelId) {
      continue;
    }
    const offers = exports?.filter((offer) => offer.extension === format) ?? [];
    const base = { format, fidelity: route.fidelity };
    if (offers.length > 1 || (offers.length === 1 && exportIds.has(format) && offers[0]?.id !== format)) {
      formats.push(...entriesById(base, offers));
      continue;
    }
    // A transcoded extension that is also an export's ID names that export at the runtime.
    if (offers.length === 0 && exportIds.has(format)) {
      continue;
    }
    formats.push({ ...base, direct: route.transcoderId === undefined });
  }

  return formats.sort((a, b) => a.format.localeCompare(b.format) || exportTargetOf(a).localeCompare(exportTargetOf(b)));
}

/**
 * Lookup a format's display configuration (name + description) from
 * the constants table. Returns `undefined` for unknown extensions.
 */
export function getFormatInfo(format: FileExtension): { name: string; description: string } | undefined {
  if (format in formatConfigurations) {
    return formatConfigurations[format];
  }
  return undefined;
}
