import { z } from 'zod';
import { resetLeaf } from '#leaf-merge.js';
import type { ResetLeaf } from '#leaf-merge.js';

/**
 * A pane or plugin id. Lowercase words joined by hyphens or dots, such as `export` or `plugin.slicer`, so a plugin can
 * take its own namespace without a change here.
 */
const paneNamespaceSchema = z.string().regex(/^[a-z][a-z\d-]*(?:\.[a-z][a-z\d-]*)*$/u);

/** A setting's key inside its pane, such as `preferredFormat`. */
const settingKeySchema = z.string().regex(/^[a-zA-Z][a-zA-Z\d]*$/u);

/**
 * One pane's settings, keyed by setting. Values are plain JSON: each pane parses its own leaves when it reads them, so a
 * leaf this build does not know (a plugin's, or a later build's) is kept as it was rather than dropped.
 */
const paneSettingsSchema = z.record(settingKeySchema, z.json().optional());

/**
 * The `workbench-preferences` section: the person's settings for workbench panes and plugin capabilities, one record per
 * pane id. Every leaf is absent until the person (or the pane, for a remembered choice) sets it.
 *
 * @public
 */
export const workbenchPreferencesSchema = z.strictObject({
  version: z.literal(1),
  panes: z.record(paneNamespaceSchema, paneSettingsSchema),
});

/**
 * A parsed `workbench-preferences` section.
 *
 * @public
 */
export type WorkbenchPreferences = z.infer<typeof workbenchPreferencesSchema>;

/**
 * Workbench preferences with nothing set.
 *
 * @public
 */
export const emptyWorkbenchPreferences: WorkbenchPreferences = Object.freeze({ version: 1, panes: {} });

/**
 * A stored pane setting value: plain JSON.
 *
 * @public
 */
export type PaneSettingValue = z.infer<ReturnType<typeof z.json>>;

/**
 * Where one pane setting lives in the section, and how its stored value is read. Panes declare these next to their
 * code; the section itself never lists them.
 *
 * @public
 */
export type PaneSettingAddress<T> = Readonly<{
  pane: string;
  key: string;
  /** The stored leaf as this setting's value, or `undefined` when it is absent or not one this build understands. */
  parse: (value: unknown) => T | undefined;
}>;

/**
 * Read one pane setting.
 *
 * @param preferences - The section as read.
 * @param setting - The setting's address and parser.
 * @returns The value, or `undefined` while nothing usable is stored.
 *
 * @example <caption>Read the Export pane's preferred format</caption>
 * ```typescript
 * import { emptyWorkbenchPreferences, readPaneSetting } from '@taucad/preferences';
 *
 * const preferred = readPaneSetting(emptyWorkbenchPreferences, {
 *   pane: 'export',
 *   key: 'preferredFormat',
 *   parse: (value) => (typeof value === 'string' ? value : undefined),
 * });
 * console.log(preferred); // undefined
 * ```
 *
 * @public
 */
export const readPaneSetting = <T>(preferences: WorkbenchPreferences, setting: PaneSettingAddress<T>): T | undefined =>
  setting.parse(preferences.panes[setting.pane]?.[setting.key]);

/**
 * A write to the `workbench-preferences` section: per pane, the settings to set, or to reset with `resetLeaf`. Each
 * setting's value is replaced whole, never merged into what is stored, and the names of panes and settings are never
 * read as the section's own fields (a setting may be called `version`).
 *
 * @public
 */
export type WorkbenchPatch = Readonly<{
  panes?: Readonly<Record<string, Readonly<Record<string, PaneSettingValue | ResetLeaf>>>>;
}>;

/**
 * The patch that sets one pane setting, or resets it when `value` is `undefined` or `null`.
 *
 * @param setting - The setting's address.
 * @param value - The value to store, plain JSON, or `undefined` (or `null`) to remove the setting.
 * @returns A patch for the `workbench-preferences` section.
 *
 * @public
 */
export const paneSettingPatch = (
  setting: Pick<PaneSettingAddress<unknown>, 'pane' | 'key'>,
  value: PaneSettingValue | undefined,
): WorkbenchPatch => ({ panes: { [setting.pane]: { [setting.key]: value ?? resetLeaf } } });

/**
 * Apply a {@link WorkbenchPatch}: each named setting is replaced or removed whole; every other pane and setting is kept.
 * The input is not mutated.
 *
 * @param stored - The section as stored, read immediately before the write.
 * @param patch - The settings to set or reset.
 * @returns The merged section.
 *
 * @public
 */
export const mergeWorkbenchPreferences = (
  stored: WorkbenchPreferences,
  patch: WorkbenchPatch,
): WorkbenchPreferences => {
  const panes = { ...stored.panes };
  for (const [pane, settings] of Object.entries(patch.panes ?? {})) {
    // A setting the patch names is replaced or, given `resetLeaf`, dropped; the pane's other settings stay.
    const kept = Object.entries(panes[pane] ?? {}).filter(([key]) => !Object.hasOwn(settings, key));
    const set = Object.entries(settings).filter((entry): entry is [string, PaneSettingValue] => entry[1] !== resetLeaf);
    panes[pane] = Object.fromEntries([...kept, ...set]);
  }
  return { ...stored, panes };
};
