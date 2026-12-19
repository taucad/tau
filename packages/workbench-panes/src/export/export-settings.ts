import type { FileExtension } from '@taucad/types';
import { fileExtensionSet } from '@taucad/types/constants/mime-types';
import { definePaneSetting } from '#host/pane-settings.js';
import type { PaneSetting } from '#host/pane-settings.js';
import { exportTargetOf } from '#export/export-source.js';
import type { ExportFormatEntry, ExportTarget } from '#export/export-source.js';

const parseFormat = (value: unknown): FileExtension | undefined =>
  typeof value === 'string' && fileExtensionSet.has(value as FileExtension) ? (value as FileExtension) : undefined;

/**
 * The Export pane's person-level settings, kept across projects.
 *
 * - `preferredFormat`: the format a project starts with, chosen in Settings. Unset means "last used".
 * - `lastFormat`: the format last chosen in any project's Export pane; written by the pane on every choice.
 *
 * A project's own choice (its `.tau/export/preferences.json`) still wins over both.
 *
 * @public
 */
export const exportPaneSettings: Readonly<{
  preferredFormat: PaneSetting<FileExtension>;
  lastFormat: PaneSetting<FileExtension>;
}> = Object.freeze({
  preferredFormat: definePaneSetting({ pane: 'export', key: 'preferredFormat', parse: parseFormat }),
  lastFormat: definePaneSetting({ pane: 'export', key: 'lastFormat', parse: parseFormat }),
});

/**
 * Formats the Export pane lists first; the rest open from its "More formats" row. Settings offers these as the
 * preferred format.
 *
 * @public
 */
export const commonExportFormats: readonly FileExtension[] = Object.freeze([
  'step',
  '3mf',
  'glb',
  'obj',
  'stl',
  'usdz',
]);

/**
 * The entry a project's Export pane starts with: the project's own choice, else the person's preferred format, else
 * the format they last used. A kept list from before one format per export resolves to its first target in the entry's
 * offered order, as it did then. The person's formats are extensions, so they match only an entry that names no export
 * ID (even one whose ID reads like an extension); a project's choice may name either.
 *
 * @param candidates - The project's kept choice, the preferred format and the last-used format, in that order.
 * @param offered - The entries offered, in their order.
 * @returns The target to select (see `exportTargetOf`), or `undefined` when none of them is offered.
 *
 * @public
 */
export function resolveInitialExportFormat(
  candidates: Readonly<{
    project: readonly ExportTarget[];
    preferred: FileExtension | undefined;
    last: FileExtension | undefined;
  }>,
  offered: ReadonlyArray<Pick<ExportFormatEntry, 'format' | 'exportId'>>,
): ExportTarget | undefined {
  const { project, preferred, last } = candidates;
  const fromProject = offered.map((entry) => exportTargetOf(entry)).find((target) => project.includes(target));
  if (fromProject !== undefined) {
    return fromProject;
  }
  const plainFormats = new Set(offered.filter((entry) => entry.exportId === undefined).map(({ format }) => format));
  return [preferred, last].find((format): format is FileExtension => format !== undefined && plainFormats.has(format));
}
