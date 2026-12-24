import { useState } from 'react';

/**
 * A pane setting's value: plain JSON without `null` (an unset setting is `undefined`), so any host can store it as it
 * stores the rest of the person's settings.
 *
 * @public
 */
export type PaneSettingValue = string | number | boolean | PaneSettingValue[] | { [key: string]: PaneSettingValue };

/**
 * One setting a workbench pane, or a plugin capability, keeps for the person across projects: its pane id, its key and
 * how a stored value is read back. Declare it next to the pane that uses it with {@link definePaneSetting}. A host that
 * keeps the person's settings stores every pane's settings the same way, so a new setting needs no change to its
 * storage; each host still chooses whether to offer that storage to the subtree the pane mounts in.
 *
 * @public
 */
export type PaneSetting<T extends PaneSettingValue> = Readonly<{
  /** The pane or plugin id, such as `export` or `plugin.slicer`. */
  pane: string;
  /** The setting's key inside its pane, such as `preferredFormat`. */
  key: string;
  /**
   * The stored value as this setting's value.
   *
   * @param value - The stored JSON, or `undefined` while nothing is stored.
   * @returns The value, or `undefined` when nothing usable is stored.
   */
  parse: (value: unknown) => T | undefined;
}>;

/**
 * A setting's value, `undefined` while unset, and its writer; writing `undefined` resets it.
 *
 * @public
 */
export type PaneSettingState<T extends PaneSettingValue> = readonly [
  value: T | undefined,
  setValue: (next: T | undefined) => void,
];

/**
 * Where the host keeps pane settings. A hook: it is called during render, once per setting.
 *
 * @public
 */
export type UsePaneSetting = <T extends PaneSettingValue>(setting: PaneSetting<T>) => PaneSettingState<T>;

/**
 * The rule for a pane or plugin id: lowercase words joined by hyphens, namespaced with dots, such as `export` or
 * `plugin.slicer`. The host's storage refuses any other id.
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
 * Declare a pane setting.
 *
 * @param setting - The setting's pane id ({@link paneIdPattern}), its key inside the pane ({@link settingKeyPattern})
 *   and `parse`, which reads a stored value and returns `undefined` for anything it does not accept.
 * @returns The setting.
 * @throws {TypeError} When the pane id or key breaks its rule, so a malformed id fails where it is declared.
 *
 * @example <caption>A plugin pane's remembered layer height</caption>
 * ```typescript
 * import { definePaneSetting } from '@taucad/workbench-panes/host/pane-settings';
 *
 * const layerHeight = definePaneSetting({
 *   pane: 'plugin.slicer',
 *   key: 'layerHeight',
 *   parse: (value) => (typeof value === 'number' && value > 0 ? value : undefined),
 * });
 * ```
 *
 * @public
 */
export const definePaneSetting = <T extends PaneSettingValue>(setting: PaneSetting<T>): PaneSetting<T> => {
  const { pane, key, parse } = setting;
  if (!paneIdPattern.test(pane)) {
    throw new TypeError(
      `definePaneSetting: pane id "${pane}" is not valid. Use lowercase words joined by hyphens, namespaced with dots, such as "plugin.slicer".`,
    );
  }
  if (!settingKeyPattern.test(key)) {
    throw new TypeError(
      `definePaneSetting: key "${key}" of pane "${pane}" is not valid. Use camel case, such as "preferredFormat".`,
    );
  }
  return Object.freeze({ pane, key, parse });
};

/**
 * Pane settings kept for as long as the pane is mounted, for a host that keeps none.
 *
 * @param _setting - The setting; unused, as nothing outlives the pane.
 * @returns The value and its writer.
 *
 * @public
 */
export const useMountedPaneSetting: UsePaneSetting = <T extends PaneSettingValue>(
  _setting: PaneSetting<T>,
): PaneSettingState<T> => {
  const [value, setValue] = useState<T>();
  return [value, setValue] as const;
};
