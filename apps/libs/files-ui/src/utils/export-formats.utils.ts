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
 * Derive the list of available export formats for a given kernel from the
 * runtime client's capabilities manifest.
 *
 * Each format is reduced to the "best" route (BREP > mesh, direct > transcoded)
 * via `bestRouteFor`. Formats whose best route is on a different kernel are
 * excluded so the list reflects only routes the active kernel can serve.
 *
 * An extension that several of the evaluation's `exports` write (a board's bill of materials and its pick-and-place
 * file are both CSV) becomes one entry per export, each carrying its export ID and title, because exporting the bare
 * extension is ambiguous.
 */
export function deriveAvailableFormats(
  client: RuntimeClient | undefined,
  activeKernelId: string | undefined,
  exports: readonly ExportOffer[] = [],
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

  const formats: FormatEntry[] = [];
  for (const format of targetFormats) {
    const route = bestRouteForActiveKernel(client, format, activeKernelId);
    if (!route || route.kernelId !== activeKernelId) {
      continue;
    }
    const offers = exports.filter((offer) => offer.extension === format);
    if (offers.length > 1) {
      for (const offer of offers) {
        formats.push({
          format,
          fidelity: route.fidelity,
          direct: true,
          exportId: offer.id,
          title: offer.title,
          ...(offer.options === undefined ? {} : { options: offer.options }),
        });
      }
      continue;
    }
    formats.push({
      format,
      fidelity: route.fidelity,
      direct: route.transcoderId === undefined,
    });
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
