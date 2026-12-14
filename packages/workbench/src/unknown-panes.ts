// Read-side tolerance for pane ids. A record on disk, or a value from another build of Tau, may name a pane this build
// does not know: one a newer Tau added, or one an older Tau had before it was renamed or withdrawn. Such a pane is
// dropped, never refused, so everything else in the record still applies. Every function here takes the raw JSON value
// before the strict schema parses it and leaves whatever it does not recognise for that schema to judge. The rule is
// the same for every pane id; no id is mapped to another.
import { z } from 'zod';
import { paneIds } from '#records.schema.js';

const knownPaneIds: ReadonlySet<string> = new Set(paneIds);

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * Whether this build of Tau knows a pane id.
 *
 * @param value - Any value.
 * @returns `true` for one of `paneIds`.
 * @public
 */
export const isKnownPaneId = (value: unknown): value is (typeof paneIds)[number] =>
  typeof value === 'string' && knownPaneIds.has(value);

/**
 * The pane a raw tab names when this build does not know it.
 *
 * @param tab - One raw tab.
 * @returns The unknown pane id, or `undefined`.
 */
const unknownPaneOfTab = (tab: unknown): string | undefined =>
  isPlainObject(tab) && tab['kind'] === 'pane' && typeof tab['pane'] === 'string' && !knownPaneIds.has(tab['pane'])
    ? tab['pane']
    : undefined;

/**
 * The unknown pane a raw list entry names: a pane id itself, a pane tab, or an entry that carries a pane tab as `tab`.
 *
 * @param entry - One raw list entry.
 * @returns The unknown pane id, or `undefined` when the entry names none.
 */
const unknownPaneOfEntry = (entry: unknown): string | undefined =>
  typeof entry === 'string'
    ? knownPaneIds.has(entry)
      ? undefined
      : entry
    : (unknownPaneOfTab(entry) ?? (isPlainObject(entry) ? unknownPaneOfTab(entry['tab']) : undefined));

/**
 * A list schema that drops each entry naming a pane this build does not know before `list` validates the rest: for
 * lists of pane ids or tabs that come from another build of Tau, such as a chat turn's workbench snapshot from a page
 * that is older or newer than the server. An entry names a pane when it is the pane id, a pane tab, or an entry that
 * carries a pane tab as `tab`. The JSON Schema and the input type are `list`'s own, so a producer is still checked
 * against the strict list.
 *
 * @param list - The strict list schema.
 * @returns The tolerant list schema.
 * @public
 */
export const knownPanesOnly = <List extends z.ZodType>(
  list: List,
): z.ZodPipe<z.ZodTransform<z.input<List>, z.input<List>>, List> =>
  z.preprocess(
    (value: z.input<List>): unknown =>
      Array.isArray(value) ? value.filter((entry) => unknownPaneOfEntry(entry) === undefined) : value,
    list,
  ) as unknown as z.ZodPipe<z.ZodTransform<z.input<List>, z.input<List>>, List>;

/**
 * One raw lane node without its unknown pane tabs. A group keeps its active tab where that tab survives; when the
 * active tab is the one dropped, the group shows its last tab, the record's default. A group the drop leaves without
 * tabs is removed from its split, and a split left with one child becomes that child at the split's size. A group that
 * was already empty is a launcher and stays.
 *
 * @param node - One raw lane node.
 * @param dropped - Collects each pane id dropped.
 * @returns The node, or `undefined` when the drop emptied it.
 */
const withoutUnknownPaneTabs = (node: unknown, dropped: Set<string>): unknown => {
  if (!isPlainObject(node)) {
    return node;
  }
  if (node['kind'] === 'group' && Array.isArray(node['tabs'])) {
    const tabs: unknown[] = node['tabs'];
    const kept = tabs.filter((tab) => {
      const pane = unknownPaneOfTab(tab);
      if (pane !== undefined) {
        dropped.add(pane);
      }
      return pane === undefined;
    });
    if (kept.length === tabs.length) {
      return node;
    }
    if (kept.length === 0) {
      return undefined;
    }
    const { active, ...rest } = node;
    const activeTab = typeof active === 'number' ? tabs[active] : undefined;
    const index = activeTab === undefined ? -1 : kept.indexOf(activeTab);
    return { ...rest, tabs: kept, ...(index === -1 ? {} : { active: index }) };
  }
  if (node['kind'] === 'split' && Array.isArray(node['children'])) {
    const children: unknown[] = node['children'];
    const kept = children.map((child) => withoutUnknownPaneTabs(child, dropped)).filter((child) => child !== undefined);
    if (kept.length === 0) {
      return undefined;
    }
    if (kept.length === 1) {
      const [only] = kept;
      if (!isPlainObject(only)) {
        return only;
      }
      const { size: _childSize, ...child } = only;
      return node['size'] === undefined ? child : { ...child, size: node['size'] };
    }
    return kept.length === children.length && kept.every((child, index) => child === children[index])
      ? node
      : { ...node, children: kept };
  }
  return node;
};

/**
 * One raw lane tree without its unknown pane tabs. A lane the drop empties becomes one empty group, the lane a reset
 * layout has, which the page shows as its launcher.
 *
 * @param lane - The raw lane tree.
 * @param dropped - Collects each pane id dropped.
 * @returns The lane to validate.
 */
const laneWithoutUnknownPanes = (lane: unknown, dropped: Set<string>): unknown =>
  withoutUnknownPaneTabs(lane, dropped) ?? { kind: 'group', tabs: [] };

/**
 * One raw object keyed by pane id without the keys this build does not know.
 *
 * @param value - The raw object.
 * @param dropped - Collects each pane id dropped.
 * @returns The object to validate.
 */
const keysWithoutUnknownPanes = (value: unknown, dropped: Set<string>): unknown => {
  if (!isPlainObject(value)) {
    return value;
  }
  const unknown = Object.keys(value).filter((key) => !knownPaneIds.has(key));
  for (const key of unknown) {
    dropped.add(key);
  }
  return unknown.length === 0
    ? value
    : Object.fromEntries(Object.entries(value).filter(([key]) => knownPaneIds.has(key)));
};

/**
 * A raw record without the panes this build does not know: unknown pane tabs leave the `viewer` and `workbench` lane
 * trees (layout and named layout), and unknown pane keys leave `sections` and `panes` (device). Any other field is
 * returned as it was.
 *
 * @param record - The record's parsed JSON, before validation.
 * @returns The record to validate, and each pane id dropped, once, in the order met.
 */
export const recordWithoutUnknownPanes = (
  record: unknown,
): Readonly<{ record: unknown; dropped: readonly string[] }> => {
  if (!isPlainObject(record)) {
    return { record, dropped: [] };
  }
  const dropped = new Set<string>();
  const next: Record<string, unknown> = { ...record };
  for (const lane of ['viewer', 'workbench'] as const) {
    if (lane in record) {
      next[lane] = laneWithoutUnknownPanes(record[lane], dropped);
    }
  }
  for (const key of ['sections', 'panes'] as const) {
    if (key in record) {
      next[key] = keysWithoutUnknownPanes(record[key], dropped);
    }
  }
  return dropped.size === 0 ? { record, dropped: [] } : { record: next, dropped: [...dropped] };
};
