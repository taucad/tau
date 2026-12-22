import { Fragment } from 'react';
import { Cpu, RotateCcw } from 'lucide-react';
import {
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuSwitchItem,
} from '@taucad/ui/components/dropdown-menu';
import { DropdownMenuSliderItem } from '@taucad/ui/components/menu-slider-item';
import { keepMenuOpen, SettingsSubViewRow } from '#cad/settings-sub-view-row.jsx';
import { SettingsNumberRow, useIsSettingsSheet } from '#cad/settings-number-row.jsx';
import { useViewerSettingsResetPart } from '#cad/viewer-settings-reset.jsx';

/** A JSON Schema node, as far as the kernel settings read one. */
type SchemaNode = Readonly<{
  type?: unknown;
  title?: unknown;
  description?: unknown;
  default?: unknown;
  minimum?: unknown;
  maximum?: unknown;
  exclusiveMinimum?: unknown;
  exclusiveMaximum?: unknown;
  multipleOf?: unknown;
  examples?: unknown;
  enum?: unknown;
  oneOf?: unknown;
  properties?: Readonly<Record<string, SchemaNode>>;
  'x-tau-unit'?: unknown;
  'x-tau-labels'?: unknown;
  'x-tau-role'?: unknown;
  deprecated?: unknown;
}>;

type NumberField = Readonly<{
  kind: 'number';
  path: readonly string[];
  label: string;
  unit: string | undefined;
  min: number;
  max: number;
  /** False when `min` only starts the drag window. */
  hasMinimum: boolean;
  /** False when `max` only ends the drag window: a typed value may go past it. */
  hasMaximum: boolean;
  exclusiveMinimum: number | undefined;
  exclusiveMaximum: number | undefined;
  step: number;
  /** What the row shows with no value: the default, else the schema's first example (an option the kernel resolves). */
  shown: number;
}>;

type BooleanField = Readonly<{
  kind: 'boolean';
  path: readonly string[];
  label: string;
  /** What the kernel uses while nothing is set at the path: the view's default, else the schema's. */
  defaultValue: boolean | undefined;
}>;

/** The value an unset enum row offers when the schema declares no default: the kernel decides, so the row says so. */
const kernelDefaultValue = '';

/**
 * One of a string enum: a dropdown row showing the current value, opening a submenu of the values. A schema without
 * a default (the kernel resolves the value, perhaps from another option) also offers Default, which unsets it.
 */
type EnumField = Readonly<{
  kind: 'enum';
  path: readonly string[];
  label: string;
  values: ReadonlyArray<Readonly<{ value: string; label: string }>>;
  /** The schema's or the view's default; `undefined` when the kernel resolves an unset value itself. */
  defaultValue: string | undefined;
}>;

/**
 * A setting that is one of a list of presets or an explicit object, never both: a `oneOf` of a string enum and an
 * object. It shows as one radio list, the presets then Custom; Custom also shows the object's number rows in their
 * units. A choice replaces the whole value; nothing is carried across.
 */
type ChoiceField = Readonly<{
  kind: 'choice';
  path: readonly string[];
  label: string;
  presets: readonly string[];
  explicitFields: readonly NumberField[];
  /** The explicit object a choice of Custom starts with: each field's example value. */
  explicitSeed: Readonly<Record<string, number>>;
}>;

/** The radio value that stands for a choice's explicit object; preset names never contain a space. */
const customChoiceValue = 'custom values';

/**
 * An object inside a group: a row that opens its own sub-view, whose settings lay out as groups again (its leaves, then
 * each of its objects under its title), to any depth.
 */
type ObjectField = Readonly<{
  kind: 'object';
  path: readonly string[];
  label: string;
  // oxlint-disable-next-line typescript/no-use-before-define -- the group and the object field are mutually recursive.
  groups: readonly KernelSettingsGroup[];
}>;

/**
 * A run of settings under an optional heading: a level's leaves, or one object's leaves and the rows of the objects
 * inside it.
 *
 * @public
 */
export type KernelSettingsGroup = Readonly<{
  label: string | undefined;
  fields: ReadonlyArray<NumberField | BooleanField | EnumField | ChoiceField | ObjectField>;
}>;

const asNumber = (value: unknown): number | undefined => (typeof value === 'number' ? value : undefined);

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;

const firstExample = (node: SchemaNode): number | undefined =>
  Array.isArray(node.examples) ? asNumber(node.examples[0]) : undefined;

/** `linearTolerance` → `Linear tolerance`, the menu's sentence case. */
const humanize = (key: string): string => {
  const words = key
    .replaceAll(/([\da-z])([A-Z])/g, '$1 $2')
    .replaceAll(/[_-]+/g, ' ')
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

const unitSymbols: Readonly<Record<string, string>> = { deg: '°', percent: '%' };

/** One step a tenth of the default's order of magnitude, so a drag can reach values near the default. */
const stepFor = (value: number, isInteger: boolean): number => {
  const step = value === 0 ? 0.01 : 10 ** (Math.floor(Math.log10(Math.abs(value))) - 1);
  return isInteger ? Math.max(1, Math.round(step)) : step;
};

/** A string enum's values with their labels: the schema's `x-tau-labels`, else each value in sentence case. */
const enumValues = (node: SchemaNode): Array<{ value: string; label: string }> | undefined => {
  if (!Array.isArray(node.enum) || (node.type !== undefined && node.type !== 'string')) {
    return undefined;
  }
  const values = node.enum.filter((value): value is string => typeof value === 'string');
  if (values.length === 0 || values.length !== node.enum.length) {
    return undefined;
  }
  const labels = asRecord(node['x-tau-labels']) ?? {};
  return values.map((value) => {
    const label = labels[value];
    return { value, label: typeof label === 'string' ? label : humanize(value) };
  });
};

const toField = (
  path: readonly string[],
  node: SchemaNode,
  fallback: unknown,
): NumberField | BooleanField | EnumField | undefined => {
  const label = typeof node.title === 'string' ? node.title : humanize(path.at(-1) ?? '');
  if (node.type === 'boolean') {
    const defaultValue = [fallback, node.default].find((value): value is boolean => typeof value === 'boolean');
    return { kind: 'boolean', path, label, defaultValue };
  }
  const values = enumValues(node);
  if (values) {
    const defaultValue = [fallback, node.default].find(
      (value): value is string => typeof value === 'string' && values.some((entry) => entry.value === value),
    );
    return { kind: 'enum', path, label, values, defaultValue };
  }
  if (node.type !== 'number' && node.type !== 'integer') {
    // ponytail: numbers, switches and enums only; a kernel offering free text adds its row kind here.
    return undefined;
  }
  const isInteger = node.type === 'integer';
  const defaultValue = asNumber(node.default) ?? asNumber(fallback) ?? firstExample(node) ?? 0;
  const step = asNumber(node.multipleOf) ?? stepFor(defaultValue, isInteger);
  const minimum = asNumber(node.minimum);
  const maximum = asNumber(node.maximum);
  const exclusiveMinimum = asNumber(node.exclusiveMinimum);
  const exclusiveMaximum = asNumber(node.exclusiveMaximum);
  // Without a declared bound, the parameter form's window: zero to twice the default.
  const windowMax = defaultValue > 0 ? defaultValue * 2 : 100;
  const unit = typeof node['x-tau-unit'] === 'string' ? node['x-tau-unit'] : undefined;
  return {
    kind: 'number',
    path,
    label,
    unit: unit === undefined ? undefined : (unitSymbols[unit] ?? unit),
    min: minimum ?? (exclusiveMinimum === undefined ? 0 : exclusiveMinimum + step),
    max: maximum ?? (exclusiveMaximum === undefined ? windowMax : exclusiveMaximum - step),
    hasMinimum: minimum !== undefined,
    hasMaximum: maximum !== undefined,
    exclusiveMinimum,
    exclusiveMaximum,
    step,
    shown: defaultValue,
  };
};

/**
 * Read a `oneOf` of exactly one string enum and one object with properties as a preset-or-explicit choice.
 *
 * @param path - The setting's path.
 * @param node - The setting's schema.
 * @returns The choice field, or `undefined` when the schema is not that union.
 */
const toChoiceField = (path: readonly string[], node: SchemaNode): ChoiceField | undefined => {
  const key = path.at(-1) ?? '';
  if (!Array.isArray(node.oneOf) || node.oneOf.length !== 2) {
    return undefined;
  }
  const branches = node.oneOf as SchemaNode[];
  const presetBranch = branches.find((branch) => branch.type === 'string' && Array.isArray(branch.enum));
  const explicitBranch = branches.find((branch) => branch.type === 'object' && branch.properties);
  const presets = (presetBranch?.enum as unknown[] | undefined)?.filter(
    (value): value is string => typeof value === 'string',
  );
  if (!presets || presets.length === 0 || !explicitBranch?.properties) {
    return undefined;
  }
  const explicitFields: NumberField[] = [];
  const explicitSeed: Record<string, number> = {};
  for (const [leaf, child] of Object.entries(explicitBranch.properties)) {
    const field = toField([...path, leaf], child, undefined);
    if (field?.kind === 'number') {
      explicitFields.push(field);
      explicitSeed[leaf] = firstExample(child) ?? field.min;
    }
  }
  if (explicitFields.length === 0) {
    return undefined;
  }
  return {
    kind: 'choice',
    path,
    label: typeof node.title === 'string' ? node.title : humanize(key),
    presets,
    explicitFields,
    explicitSeed,
  };
};

const titleOf = (key: string, node: SchemaNode): string =>
  typeof node.title === 'string' ? node.title : humanize(key);

/**
 * One level's settings: its leaves first, then each object under its title, and each preset-or-explicit choice under its
 * own title. Inside an object, an object is a row that opens its own sub-view of groups, to any depth, so no setting a
 * kernel declares is dropped for sitting deep.
 */
const groupsAt = (
  properties: Readonly<Record<string, SchemaNode>>,
  prefix: readonly string[],
  defaults: Record<string, unknown>,
): KernelSettingsGroup[] => {
  const loose: Array<NumberField | BooleanField | EnumField> = [];
  const groups: KernelSettingsGroup[] = [];
  for (const [key, node] of Object.entries(properties)) {
    const path = [...prefix, key];
    const choice = toChoiceField(path, node);
    if (choice) {
      groups.push({ label: choice.label, fields: [choice] });
      continue;
    }
    if (node.type === 'object' && node.properties) {
      const nested = asRecord(defaults[key] ?? node.default) ?? {};
      /* A choice draws no title of its own, so each one inside the object is a group under its own title, after the
         object's other settings: two choices with the same presets stay told apart. */
      const choiceGroups: KernelSettingsGroup[] = [];
      const fields = Object.entries(node.properties).flatMap(
        ([leaf, child]): Array<KernelSettingsGroup['fields'][number]> => {
          const leafPath = [...path, leaf];
          const leafChoice = toChoiceField(leafPath, child);
          if (leafChoice) {
            choiceGroups.push({ label: leafChoice.label, fields: [leafChoice] });
            return [];
          }
          if (child.type === 'object' && child.properties) {
            const inner = groupsAt(child.properties, leafPath, asRecord(nested[leaf] ?? child.default) ?? {});
            return inner.length > 0
              ? [
                  {
                    kind: 'object',
                    path: leafPath,
                    label: titleOf(leaf, child),
                    groups: inner,
                  },
                ]
              : [];
          }
          const field = toField(leafPath, child, nested[leaf]);
          return field ? [field] : [];
        },
      );
      if (fields.length > 0) {
        groups.push({ label: titleOf(key, node), fields });
      }
      groups.push(...choiceGroups);
      continue;
    }
    const field = toField(path, node, defaults[key]);
    if (field) {
      loose.push(field);
    }
  }
  return loose.length > 0 ? [{ label: undefined, fields: loose }, ...groups] : groups;
};

/**
 * The settings a view's option schema offers: its top-level leaves, then each object's leaves under its title (an
 * object inside one is a row that opens its own sub-view, recursively), and each preset-or-explicit choice under its
 * own title. A top-level option the schema marks `deprecated` is offered only while it is set, so it can be changed
 * back or reset.
 *
 * @public
 */
export const kernelSettingsGroups = (
  schema: unknown,
  defaults: Record<string, unknown>,
  values: Record<string, unknown> = {},
): KernelSettingsGroup[] =>
  groupsAt(
    Object.fromEntries(
      Object.entries((schema as SchemaNode | undefined)?.properties ?? {}).filter(
        ([key, node]) => node.deprecated !== true || values[key] !== undefined,
      ),
    ),
    [],
    defaults,
  );

/** The `x-tau-role` of a view's board-side option (electronics viewer charter D15). */
const boardSideRole = 'board-side';

/**
 * A view's board-side option: the top-level string option its schema annotates `x-tau-role: 'board-side'`, with its
 * two values, the top side first. The viewer bar's Flip sets it without knowing its name.
 *
 * @public
 */
export type BoardSideOption = Readonly<{
  key: string;
  values: readonly [top: string, bottom: string];
  /** The value the kernel uses while the option is unset. */
  defaultValue: string;
}>;

/**
 * Finds a view's board-side option.
 *
 * @param schema - The view's options JSON Schema.
 * @param defaults - The view's option defaults.
 * @returns The option, or `undefined` when the view declares none (or one that is not a two-value enum).
 * @public
 */
export const findBoardSideOption = (
  schema: unknown,
  defaults: Record<string, unknown>,
): BoardSideOption | undefined => {
  for (const [key, node] of Object.entries((schema as SchemaNode | undefined)?.properties ?? {})) {
    const values = node['x-tau-role'] === boardSideRole ? enumValues(node) : undefined;
    const [top, bottom] = values ?? [];
    if (values?.length === 2 && top && bottom) {
      const fallback = [defaults[key], node.default].find(
        (value): value is string => value === top.value || value === bottom.value,
      );
      return { key, values: [top.value, bottom.value], defaultValue: fallback ?? top.value };
    }
  }
  return undefined;
};

const readPath = (source: Record<string, unknown>, path: readonly string[]): unknown => {
  let value: unknown = source;
  for (const key of path) {
    value = value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;
  }
  return value;
};

/**
 * The whole option set with one setting changed: a kernel reads every declared value, not only the changed one.
 * A nested leaf merges only into an object: a preset string beside it is replaced, never merged. A top-level
 * `undefined` removes the setting.
 *
 * @public
 */
export const withSetting = (
  current: Readonly<{
    values: Record<string, unknown>;
    defaults: Record<string, unknown>;
  }>,
  path: readonly string[],
  value: unknown,
): Record<string, unknown> => {
  const { values, defaults } = current;
  const [key, ...rest] = path;
  if (key === undefined) {
    return values;
  }
  const merged = { ...defaults, ...values };
  if (rest.length === 0) {
    if (value === undefined) {
      // An unset value is absent, so the kernel resolves it; a present `undefined` would not survive the record.
      return Object.fromEntries(Object.entries(merged).filter(([name]) => name !== key));
    }
    return { ...merged, [key]: value };
  }
  // Each level merges only into an object: a preset string in the way is replaced, never merged.
  const nested = withSetting(
    {
      values: asRecord(values[key]) ?? {},
      defaults: asRecord(defaults[key]) ?? {},
    },
    rest,
    value,
  );
  return { ...merged, [key]: nested };
};

/**
 * How many settings differ from the kernel's defaults.
 *
 * @public
 */
export const countChangedSettings = (
  groups: readonly KernelSettingsGroup[],
  values: Record<string, unknown>,
  defaults: Record<string, unknown>,
): number =>
  groups
    .flatMap(function leaves(
      group: KernelSettingsGroup,
    ): Array<Exclude<KernelSettingsGroup['fields'][number], ObjectField>> {
      return group.fields.flatMap((field) => (field.kind === 'object' ? field.groups.flatMap(leaves) : [field]));
    })
    .filter((field) => {
      const value = readPath(values, field.path);
      return value !== undefined && !Object.is(value, readPath(defaults, field.path));
    }).length;

type KernelSettingsProps = Readonly<{
  groups: readonly KernelSettingsGroup[];
  values: Record<string, unknown>;
  defaults: Record<string, unknown>;
  onChange: (values: Record<string, unknown>) => void;
  onReset: () => void;
}>;

/**
 * The viewer settings menu's Kernel settings: one row reading "Defaults" or how many settings are changed, opening
 * the current view's options as a sub-view of radio lists, slider rows and switch rows. Inside viewer settings the
 * menu's one "Reset viewer settings" restores them (OP17); elsewhere Reset to defaults closes the sub-view.
 * The sub-view stays open on a choice.
 * @public
 */
export function KernelSettings({
  groups,
  values,
  defaults,
  onChange,
  onReset,
}: KernelSettingsProps): React.JSX.Element {
  const changedCount = countChangedSettings(groups, values, defaults);
  const valueAt = (path: readonly string[]): unknown => readPath(values, path) ?? readPath(defaults, path);
  const isSheet = useIsSettingsSheet();
  // Inside viewer settings the menu's one "Reset viewer settings" restores these too (OP17); elsewhere the sub-view
  // keeps its own reset.
  const hasMenuReset = useViewerSettingsResetPart(changedCount > 0, onReset);
  const renderNumber = (
    field: NumberField,
    row: Readonly<{
      value: unknown;
      onValue: (next: number) => void;
      isInset?: boolean;
    }>,
  ): React.JSX.Element => {
    const onValueChange = (next: number): void => {
      // A typed value outside an exclusive bound is not a setting the kernel accepts.
      if (
        (field.exclusiveMinimum !== undefined && next <= field.exclusiveMinimum) ||
        (field.exclusiveMaximum !== undefined && next >= field.exclusiveMaximum)
      ) {
        return;
      }
      row.onValue(next);
    };
    const value = Number(row.value ?? field.shown);
    // OP86: in a sheet the row takes the Parameters pane's number field, fitted to the row.
    return isSheet ? (
      <SettingsNumberRow
        key={field.path.join('.')}
        isInset={row.isInset}
        label={field.label}
        aria-label={field.label}
        value={value}
        min={field.min}
        max={field.max}
        hasMinimum={field.hasMinimum}
        hasMaximum={field.hasMaximum}
        step={field.step}
        unit={field.unit}
        onValueChange={onValueChange}
      />
    ) : (
      <DropdownMenuSliderItem
        key={field.path.join('.')}
        isInset={row.isInset}
        value={value}
        min={field.min}
        max={field.max}
        hasMinimum={field.hasMinimum}
        hasMaximum={field.hasMaximum}
        step={field.step}
        trailingAdornment={field.unit}
        aria-label={field.label}
        onValueChange={onValueChange}
      >
        {field.label}
      </DropdownMenuSliderItem>
    );
  };
  const renderEnum = (field: EnumField): React.JSX.Element => {
    const current = valueAt(field.path);
    const selected = typeof current === 'string' ? current : (field.defaultValue ?? kernelDefaultValue);
    const options =
      field.defaultValue === undefined
        ? [{ value: kernelDefaultValue, label: 'Default' }, ...field.values]
        : field.values;
    const shown = options.find((option) => option.value === selected)?.label ?? selected;
    return (
      <DropdownMenuSub key={field.path.join('.')}>
        <DropdownMenuSubTrigger aria-label={`${field.label}, ${shown}`} textValue={field.label}>
          <span>{field.label}</span>
          <span className='ml-auto pl-3 text-muted-foreground'>{shown}</span>
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          {/* The Back row reads "Back", so the sub-view, the group named for the setting, shows its name. */}
          <DropdownMenuLabel>{field.label}</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={selected}
            onValueChange={(next) => {
              if (next !== selected) {
                onChange(withSetting({ values, defaults }, field.path, next === kernelDefaultValue ? undefined : next));
              }
            }}
          >
            {options.map((option) => (
              <DropdownMenuRadioItem key={option.value} value={option.value} onSelect={keepMenuOpen}>
                {option.label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    );
  };
  const renderChoice = (field: ChoiceField): React.JSX.Element => {
    const current = valueAt(field.path);
    const isCustom = typeof current !== 'string';
    // The stored explicit object is the whole value: an edit changes one field of it and keeps the rest as they are.
    const explicit = isCustom ? (asRecord(current) ?? {}) : {};
    const selected = isCustom ? customChoiceValue : current;
    const replace = (next: unknown): void => {
      onChange(withSetting({ values, defaults }, field.path, next));
    };
    return (
      /* A fragment, not a wrapper: the radio group and Custom's values are the menu's own parts, so a drawer draws the
         group's label over the choices' card, as every radio list's. */
      <Fragment key={field.path.join('.')}>
        {/* The setting's group names the list. */}
        <DropdownMenuRadioGroup
          value={selected}
          onValueChange={(next) => {
            if (next !== selected) {
              replace(next === customChoiceValue ? { ...field.explicitSeed } : next);
            }
          }}
        >
          {field.presets.map((preset) => (
            <DropdownMenuRadioItem key={preset} value={preset} onSelect={keepMenuOpen}>
              {humanize(preset)}
            </DropdownMenuRadioItem>
          ))}
          <DropdownMenuRadioItem value={customChoiceValue} onSelect={keepMenuOpen}>
            Custom
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        {isCustom
          ? field.explicitFields.map((explicitField) => {
              const leaf = explicitField.path.at(-1) ?? '';
              return renderNumber(explicitField, {
                value: explicit[leaf] ?? field.explicitSeed[leaf],
                onValue: (next) => {
                  replace({ ...explicit, [leaf]: next });
                },
                // The explicit values belong to Custom: their labels start where the radio labels do.
                isInset: true,
              });
            })
          : undefined}
      </Fragment>
    );
  };
  const renderGroups = (levelGroups: readonly KernelSettingsGroup[]): React.JSX.Element[] =>
    levelGroups.map((group) => (
      /* The menu's own group: in a drawer its label sits over its cards, as every section's does. Keyed by its first
         setting's path, as two groups may share a title. */
      <DropdownMenuGroup key={group.fields[0]?.path.join('.') ?? group.label ?? ''} aria-label={group.label}>
        {/* The group is named for assistive technology; its heading is for the eye. */}
        {group.label ? <DropdownMenuLabel aria-hidden='true'>{group.label}</DropdownMenuLabel> : undefined}
        {group.fields.map((field) => {
          if (field.kind === 'boolean') {
            return (
              <DropdownMenuSwitchItem
                key={field.path.join('.')}
                /* A nested switch the saved values and the view's defaults leave unset shows the schema's default,
                   which the kernel fills in. */
                isChecked={(valueAt(field.path) ?? field.defaultValue) === true}
                onIsCheckedChange={(isChecked) => {
                  onChange(withSetting({ values, defaults }, field.path, isChecked));
                }}
              >
                {field.label}
              </DropdownMenuSwitchItem>
            );
          }
          if (field.kind === 'number') {
            return renderNumber(field, {
              value: valueAt(field.path),
              onValue: (next) => {
                onChange(withSetting({ values, defaults }, field.path, next));
              },
            });
          }
          if (field.kind === 'enum') {
            return renderEnum(field);
          }
          if (field.kind === 'object') {
            return renderObject(field);
          }
          return renderChoice(field);
        })}
      </DropdownMenuGroup>
    ));
  /* An object inside a group opens its own sub-view: pushed as a page in a sheet, a submenu on desktop. */
  const renderObject = (field: ObjectField): React.JSX.Element => {
    const changed = countChangedSettings(field.groups, values, defaults);
    return (
      <SettingsSubViewRow
        key={field.path.join('.')}
        label={field.label}
        value={changed === 0 ? 'Defaults' : `${changed} changed`}
      >
        {renderGroups(field.groups)}
      </SettingsSubViewRow>
    );
  };
  return (
    <SettingsSubViewRow
      icon={<Cpu />}
      label='Kernel settings'
      value={changedCount === 0 ? 'Defaults' : `${changedCount} changed`}
    >
      {renderGroups(groups)}
      {hasMenuReset ? undefined : (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            disabled={changedCount === 0}
            onSelect={(event) => {
              event.preventDefault();
              onReset();
            }}
          >
            <RotateCcw />
            Reset to defaults
          </DropdownMenuItem>
        </>
      )}
    </SettingsSubViewRow>
  );
}
