import { z } from 'zod';
import { resetLeaf } from '#leaf-merge.js';
import type { ResetLeaf } from '#leaf-merge.js';

/**
 * The rule for a pane or plugin id: lowercase words joined by hyphens, namespaced with dots, such as `export` or
 * `plugin.slicer`, so a plugin can take its own namespace without a change here. `definePaneSetting` in
 * `@taucad/workbench-panes` applies the same rule when a setting is declared.
 *
 * @public
 */
export const paneIdPattern = /^[a-z][a-z\d-]*(?:\.[a-z][a-z\d-]*)*$/u;

/**
 * The rule for a setting's key inside its pane: camel case, such as `preferredFormat`.
 *
 * @public
 */
export const settingKeyPattern = /^[a-zA-Z][a-zA-Z\d]*$/u;

/**
 * One pane's settings, keyed by setting. Values are plain JSON: each pane parses its own leaves when it reads them, so a
 * leaf this build does not know (a plugin's, or a later build's) is kept as it was rather than dropped. Keys are read
 * as any string: an id this build would not accept is kept untouched, never a reason to read the section as empty.
 */
const paneSettingsSchema = z.record(z.string(), z.json().optional());

/**
 * The `workbench-preferences` section: the person's settings for workbench panes and plugin capabilities, one record per
 * pane id. Every leaf is absent until the person (or the pane, for a remembered choice) sets it.
 *
 * @public
 */
export const workbenchPreferencesSchema = z.strictObject({
  version: z.literal(1),
  panes: z.record(z.string(), paneSettingsSchema),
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
 * Throw when an address breaks the id rules, so a malformed id is never stored or read.
 *
 * @param setting - The setting's address.
 * @throws {TypeError} When the pane id does not match {@link paneIdPattern} or the key {@link settingKeyPattern}.
 */
const assertPaneSettingAddress = (setting: Pick<PaneSettingAddress<unknown>, 'pane' | 'key'>): void => {
  if (!paneIdPattern.test(setting.pane)) {
    throw new TypeError(
      `Pane setting pane id "${setting.pane}" is not valid: use lowercase words joined by hyphens, namespaced with dots, such as "plugin.slicer".`,
    );
  }
  if (!settingKeyPattern.test(setting.key)) {
    throw new TypeError(
      `Pane setting key "${setting.key}" of pane "${setting.pane}" is not valid: use camel case, such as "preferredFormat".`,
    );
  }
};

/**
 * Read one pane setting.
 *
 * @param preferences - The section as read.
 * @param setting - The setting's address and parser.
 * @returns The value, or `undefined` while nothing usable is stored.
 * @throws {TypeError} When the address breaks the id rules ({@link paneIdPattern}, {@link settingKeyPattern}).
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
export const readPaneSetting = <T>(
  preferences: WorkbenchPreferences,
  setting: PaneSettingAddress<T>,
): T | undefined => {
  assertPaneSettingAddress(setting);
  const { panes } = preferences;
  const settings = Object.hasOwn(panes, setting.pane) ? panes[setting.pane] : undefined;
  return setting.parse(
    settings !== undefined && Object.hasOwn(settings, setting.key) ? settings[setting.key] : undefined,
  );
};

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
 * @throws {TypeError} When the address breaks the id rules ({@link paneIdPattern}, {@link settingKeyPattern}).
 *
 * @public
 */
export const paneSettingPatch = (
  setting: Pick<PaneSettingAddress<unknown>, 'pane' | 'key'>,
  value: PaneSettingValue | undefined,
): WorkbenchPatch => {
  assertPaneSettingAddress(setting);
  return { panes: { [setting.pane]: { [setting.key]: value ?? resetLeaf } } };
};

/**
 * Apply a {@link WorkbenchPatch}: each named setting is replaced or removed whole; every other pane and setting is kept,
 * ids this build would not accept included. A pane left with no setting is removed. The input is not mutated.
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
    const storedSettings = Object.hasOwn(panes, pane) ? panes[pane] : undefined;
    const kept = Object.entries(storedSettings ?? {}).filter(([key]) => !Object.hasOwn(settings, key));
    const set = Object.entries(settings).filter((entry): entry is [string, PaneSettingValue] => entry[1] !== resetLeaf);
    const next = [...kept, ...set];
    if (next.length === 0) {
      // A pane whose last setting was reset leaves no empty record behind.
      Reflect.deleteProperty(panes, pane);
    } else {
      panes[pane] = Object.fromEntries(next);
    }
  }
  return { ...stored, panes };
};
