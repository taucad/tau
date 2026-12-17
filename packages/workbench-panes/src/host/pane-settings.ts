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
 * how a stored value is read back. Declare it next to the pane that uses it with {@link definePaneSetting}; the host
 * stores every pane's settings the same way, so a new pane needs no change to the host.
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
 * Declare a pane setting.
 *
 * @param pane - The pane or plugin id: lowercase words joined by hyphens, namespaced with dots (`plugin.slicer`).
 * @param key - The setting's key inside the pane, in camel case.
 * @param parse - Reads a stored value; returns `undefined` for anything it does not accept.
 * @returns The setting.
 *
 * @example <caption>A plugin pane's remembered layer height</caption>
 * ```typescript
 * import { definePaneSetting } from '@taucad/workbench-panes/host/pane-settings';
 *
 * const layerHeight = definePaneSetting('plugin.slicer', 'layerHeight', (value) =>
 *   typeof value === 'number' && value > 0 ? value : undefined,
 * );
 * ```
 *
 * @public
 */
export const definePaneSetting = <T extends PaneSettingValue>(
  pane: string,
  key: string,
  parse: (value: unknown) => T | undefined,
): PaneSetting<T> => Object.freeze({ pane, key, parse });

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
