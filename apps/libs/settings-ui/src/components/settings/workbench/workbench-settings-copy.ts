/**
 * Settings → Workbench copy, as data. Row titles and descriptions are the registry's `label` and `description` too, so
 * search and the rows say the same thing. Kept free of component and format-table imports: the settings catalogue reads
 * it.
 */

/** The Export group's preferred format row. */
export const preferredExportFormatCopy = {
  title: 'Preferred export format',
  description: 'The format Export starts with until you pick one in a project',
  /** The row's tooltip, one sentence per paragraph. */
  info: [
    'A format you pick in a project still wins there.',
    'When a model cannot export this format, the pane starts with the format you last used.',
    'With no format last used either, the pane asks you to select one.',
  ],
  /** The choice that keeps no preferred format. */
  lastUsed: { name: 'Last used', description: 'The format you last picked or exported' },
} as const;

/**
 * The names of the formats the row offers, in its order: `commonExportFormats` from `@taucad/workbench-panes`, upper
 * case. Spelled out here so search reaches them without loading the Export pane's modules; a test holds the two equal.
 */
export const commonExportFormatNames: readonly string[] = ['STEP', '3MF', 'GLB', 'OBJ', 'STL', 'USDZ'];
