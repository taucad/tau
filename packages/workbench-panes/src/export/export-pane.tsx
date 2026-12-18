import Form from '@rjsf/core';
import type { IChangeEvent } from '@rjsf/core';
import { Check, ChevronRight, Download, Info, OctagonAlert } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { ReactElement } from 'react';
import { useSelector } from '@xstate/react';
import type { RuntimeContentInput } from '@taucad/runtime';
import { getActiveGroupValues } from '@taucad/types';
import type { FileExtension, FileParameterEntry } from '@taucad/types';
import type { ParameterManifest } from '@taucad/parameters';
import { formatConfigurations } from '@taucad/types/constants';
import { Button } from '@taucad/ui/components/button';
import { ButtonBase } from '@taucad/ui/components/button-base';
import { FieldTrigger } from '@taucad/ui/components/field-trigger';
import { Checkbox } from '@taucad/ui/components/checkbox';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@taucad/ui/components/collapsible';
import { ComboBoxResponsive } from '@taucad/ui/components/combobox-responsive';
import type { ComboBoxSubView } from '@taucad/ui/components/combobox-responsive';
import {
  DrawerCheckboxRow,
  DrawerGroup,
  DrawerGroupLabel,
  DrawerPushPage,
  drawerRowAttributes,
  drawerRowClass,
} from '@taucad/ui/components/drawer';
import { FormatFileIcon } from '@taucad/ui/components/format-badge';
import { Label } from '@taucad/ui/components/label';
import { PanelEmptyState } from '@taucad/ui/components/panel-empty-state';
import { cn } from '@taucad/ui/utils/cn';
import type { LengthSymbol } from '@taucad/viewer/constants/length-units';
import { parameterPushPageBodyClass, useCanPushParameterPages } from '@taucad/viewer/parameters/parameter-group-card';
import type { ParameterEdit, RJSFContext } from '@taucad/viewer/parameters/rjsf-context';
import { rjsfFields } from '@taucad/viewer/parameters/rjsf-field-path';
import { templates as rjsfTemplates, widgets } from '@taucad/viewer/parameters/rjsf-theme';
import {
  mergeFormDefaults,
  normalizeRjsfFormData,
  resetRjsfField,
  rjsfDefaultFormStateBehavior,
  rjsfIdPrefix,
  rjsfIdSeparator,
} from '@taucad/viewer/parameters/rjsf-utils';
import { rjsfValidator } from '@taucad/viewer/parameters/rjsf-validator';
import { useWorkbenchPanesHost } from '#host/workbench-host.jsx';
import { useMountedPaneSetting } from '#host/pane-settings.js';
import type { UsePaneSetting } from '#host/pane-settings.js';
import { commonExportFormats, exportPaneSettings, resolveInitialExportFormat } from '#export/export-settings.js';
import {
  compileExportConfigurationManifest,
  defaultExportPreferences,
  exportTargetLabel,
  exportTargetOf,
  extractModifiedTopLevel,
  fillMissingBatchViewIds,
  groupExportFormatsByFidelity,
  resolveActiveSchema,
  runtimeContentFromRecord,
  sanitizeFormDelta,
} from '#export/export-source.js';
import type {
  ExportFormatEntry,
  ExportOptionBinding,
  ExportOptionStore,
  ExportPreferences,
  ExportPreferencesState,
  ExportSchema,
  ExportSource,
  ExportTarget,
  ExportUnavailable,
} from '#export/export-source.js';
import { PaneSurface } from '#components/pane-surface.jsx';

// Shared static fields for export form context (no search; nested groups start collapsed)
const exportFormContextBase: Pick<RJSFContext, 'searchTerm' | 'allExpanded' | 'shouldShowField'> = {
  searchTerm: '',
  allExpanded: false,
  shouldShowField: () => true,
};

const transientEdit: ParameterEdit = { kind: 'transient' };

const noSubscription = (): (() => void) => () => undefined;

/** The form's backing: an authoritative record, or a manifest alone whose values live in the preferences. */
type FormSession =
  | Readonly<{ kind: 'authoritative'; binding: ExportOptionBinding }>
  | Readonly<{ kind: 'transient'; manifest: ParameterManifest }>;

/**
 * The parameter fields of the form context for a session: authoritative commits once the record settled, otherwise
 * transient edits against the session's manifest.
 *
 * @param session - The form's backing.
 * @param entry - The settled record, if any.
 * @returns The manifest, group and edit mode.
 */
function sessionContext(
  session: FormSession,
  entry: FileParameterEntry | undefined,
): Pick<RJSFContext, 'parameterManifest' | 'parameterGroup' | 'parameterEdit'> {
  if (session.kind === 'authoritative' && entry) {
    return {
      parameterManifest: session.binding.manifest,
      parameterGroup: entry.groups[entry.activeGroup],
      parameterEdit: {
        kind: 'authoritative',
        commit: { ...session.binding.commit, group: entry.activeGroup },
      },
    };
  }
  return {
    parameterManifest: session.kind === 'transient' ? session.manifest : session.binding.manifest,
    parameterEdit: transientEdit,
  };
}

/**
 * Props of {@link ExportSchemaForm}.
 *
 * @public
 */
export type ExportSchemaFormProps = Readonly<{
  idPrefix: string;
  provider?: string;
  configuration?: string;
  /** The authoritative record behind the values; without it the values are the preferences' own. */
  optionStore?: ExportOptionStore | undefined;
  label: string;
  shouldShowLabel: boolean;
  className?: string;
  resolved: ExportSchema;
  /** The project's length display unit; model-length options convert to it. */
  lengthDisplaySymbol?: LengthSymbol;
  value: Record<string, unknown>;
  onChange: (value: Record<string, unknown>) => void;
  /** Report a failure to prepare or save; without it the form shows the failure in place. */
  onError?: ((message: string) => void) | undefined;
}>;

/**
 * One export route's option or content schema as an embedded parameter form.
 *
 * @param props - The schema, its values and where they are kept.
 * @returns The labelled form section, or its loading state while the values are prepared.
 * @public
 */
export function ExportSchemaForm({
  idPrefix,
  provider = 'runtime',
  configuration = idPrefix,
  optionStore,
  label,
  shouldShowLabel,
  className,
  resolved,
  lengthDisplaySymbol = 'mm',
  value,
  onChange,
  onError,
}: ExportSchemaFormProps): ReactElement {
  'use no memo';

  const legacyValueRef = useRef(value);
  useEffect(() => {
    legacyValueRef.current = value;
  }, [value]);
  const onErrorRef = useRef(onError);
  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);
  const [session, setSession] = useState<FormSession>();
  const [failure, setFailure] = useState<string>();
  const report = useCallback((message: string) => {
    if (onErrorRef.current) {
      onErrorRef.current(message);
    } else {
      setFailure(message);
    }
  }, []);

  const binding = session?.kind === 'authoritative' ? session.binding : undefined;
  const parameterEntry = useSyncExternalStore<FileParameterEntry | undefined>(
    binding?.subscribe ?? noSubscription,
    () => binding?.getEntry(),
  );
  const isReady = session !== undefined && (session.kind === 'transient' || parameterEntry !== undefined);
  const authoritativeValue = getActiveGroupValues(parameterEntry);
  const effectiveValue = binding && parameterEntry ? authoritativeValue : value;
  const formData = useMemo(
    () => mergeFormDefaults(resolved.schema, resolved.defaults, effectiveValue),
    [effectiveValue, resolved.defaults, resolved.schema],
  );
  const activeResolved = useMemo(
    () => resolveActiveSchema(resolved.schema, formData, resolved.defaults),
    [resolved.defaults, resolved.schema, formData],
  );
  const activeFormData = useMemo(
    () =>
      sanitizeFormDelta(
        activeResolved.schema,
        mergeFormDefaults(activeResolved.schema, activeResolved.defaults, effectiveValue),
      ),
    [activeResolved, effectiveValue],
  );
  const currentFormDataRef = useRef(activeFormData);
  useEffect(() => {
    currentFormDataRef.current = activeFormData;
  }, [activeFormData]);

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- Changing configuration invalidates the prior authority target immediately.
    setSession(undefined);
    setFailure(undefined);
    const controller = new AbortController();
    const prepare = async (): Promise<void> => {
      try {
        if (optionStore) {
          const opened = await optionStore.open({
            provider,
            configuration,
            resolved,
            legacyValues: legacyValueRef.current,
            signal: controller.signal,
          });
          controller.signal.throwIfAborted();
          setSession({ kind: 'authoritative', binding: opened });
        } else {
          const { manifest } = await compileExportConfigurationManifest(provider, configuration, resolved);
          controller.signal.throwIfAborted();
          setSession({ kind: 'transient', manifest });
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          report(`${label} could not be prepared: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    };
    // async-iife: bootstrap — the option store owns settlement beyond this form's view lifetime.
    void prepare();
    return () => {
      controller.abort();
    };
  }, [configuration, label, optionStore, provider, report, resolved]);

  useEffect(() => {
    if (binding && parameterEntry && JSON.stringify(authoritativeValue) !== JSON.stringify(value)) {
      onChange({ ...authoritativeValue });
    }
  }, [authoritativeValue, binding, onChange, parameterEntry, value]);

  const persistValues = useCallback(
    (next: Record<string, unknown>) => {
      if (!session) {
        return;
      }
      if (session.kind === 'transient') {
        onChange({ ...next });
        return;
      }
      if (!parameterEntry) {
        return;
      }
      const persist = async (): Promise<void> => {
        try {
          await session.binding.replaceValues(next);
          onChange({ ...next });
        } catch (error) {
          report(error instanceof Error ? error.message : 'Failed to update export settings.');
        }
      };
      // async-iife: bootstrap — the option store retains and drains this accepted operation.
      void persist();
    },
    [onChange, parameterEntry, report, session],
  );

  const handleChange = useCallback(
    (event: IChangeEvent<Record<string, unknown>>) => {
      const normalized = normalizeRjsfFormData(resolved.schema, event.formData ?? {}) as Record<string, unknown>;
      const nextResolved = resolveActiveSchema(resolved.schema, normalized, resolved.defaults);
      const complete = mergeFormDefaults(nextResolved.schema, nextResolved.defaults, normalized);
      const newData = fillMissingBatchViewIds(nextResolved.schema, complete);
      const sanitized = sanitizeFormDelta(nextResolved.schema, newData);
      currentFormDataRef.current = sanitized;
      const delta = Object.fromEntries(
        Object.entries(extractModifiedTopLevel(sanitized, nextResolved.defaults)).filter(
          ([key, entry]) => !Array.isArray(entry) || entry.length > 0 || Object.hasOwn(nextResolved.defaults, key),
        ),
      );
      const { mode } = sanitized;
      persistValues(typeof mode === 'string' && mode !== resolved.defaults['mode'] ? { ...delta, mode } : delta);
    },
    [persistValues, resolved.defaults, resolved.schema],
  );

  const resetSingleParameter = useCallback<RJSFContext['resetSingleParameter']>(
    (input) => {
      const reset = resetRjsfField({
        ...input,
        formData: currentFormDataRef.current,
      });
      if (reset !== undefined) {
        currentFormDataRef.current = reset;
        persistValues(extractModifiedTopLevel(reset, activeResolved.defaults));
      }
    },
    [activeResolved.defaults, persistValues],
  );

  /* On a phone inside a push host the form lays itself out as the page's cards and labelled sections. */
  const isCard = useCanPushParameterPages();
  const heading = shouldShowLabel ? <FormHeading isCard={isCard} label={label} /> : null;

  if (!isReady) {
    return (
      <section aria-label={label} className={className}>
        {heading}
        <p
          role={failure ? 'alert' : undefined}
          className={cn('px-2.5 py-2 text-xs text-muted-foreground', isCard && 'px-8')}
        >
          {failure ?? 'Loading checked settings…'}
        </p>
      </section>
    );
  }

  const formContext: RJSFContext = {
    ...exportFormContextBase,
    units: { length: { displaySymbol: lengthDisplaySymbol } },
    idPrefix,
    rootPresentation: 'embedded',
    defaultParameters: activeResolved.defaults,
    resetSingleParameter,
    ...sessionContext(session, parameterEntry),
  };

  return (
    <section aria-label={label} className={className}>
      {heading}
      {failure ? (
        <p role='alert' className={cn('px-2.5 pt-2 text-xs text-destructive', isCard && 'px-8 pb-2')}>
          {failure}
        </p>
      ) : null}
      <FormFrame isCard={isCard}>
        <Form
          schema={activeResolved.schema}
          formData={activeFormData}
          validator={rjsfValidator}
          widgets={widgets}
          fields={rjsfFields}
          templates={rjsfTemplates}
          idPrefix={idPrefix}
          idSeparator={rjsfIdSeparator}
          formContext={formContext}
          experimental_defaultFormStateBehavior={rjsfDefaultFormStateBehavior}
          onChange={handleChange}
          liveValidate='onChange'
          noHtml5Validate
        />
      </FormFrame>
    </section>
  );
}

/**
 * A form's label: the muted label above its card when pushed, else the section's small heading.
 *
 * @param props - Whether the form is a card, and its label.
 * @returns The heading.
 */
function FormHeading({ isCard, label }: { readonly isCard: boolean; readonly label: string }): ReactElement {
  return isCard ? (
    <DrawerGroupLabel role='heading' aria-level={4}>
      {label}
    </DrawerGroupLabel>
  ) : (
    <h4 className='px-2.5 pt-2 pb-1 text-xs font-medium text-muted-foreground'>{label}</h4>
  );
}

/**
 * A pushed form's frame: the form draws its own cards (a card for its plain options, a labelled section per group), so
 * the frame only spaces them under the form's label.
 *
 * @param props - Whether the form is pushed, and the form.
 * @returns The form, framed when pushed.
 */
function FormFrame({ isCard, children }: { readonly isCard: boolean; readonly children: ReactElement }): ReactElement {
  return isCard ? <div data-slot='export-options-form'>{children}</div> : children;
}

/** What an {@link ExportDrawerRow} takes: a button's properties with its name and value. */
type ExportDrawerRowProps = Omit<React.ComponentProps<'button'>, 'value'> &
  Readonly<{
    /** The row's name. */
    label: string;
    /** What the row is set to, against its chevron. */
    value?: React.ReactNode;
  }>;

/**
 * One row of the phone Export pane's card (Mobile UI Policy, Rule 5): its name, its value and a chevron; it pushes its
 * page, as a viewer settings row does. A picker's trigger takes it as its child.
 *
 * @param props - The row's name and value, and the button's own properties.
 * @returns The row.
 */
function ExportDrawerRow({ label, value, className, ...properties }: ExportDrawerRowProps): ReactElement {
  return (
    <ButtonBase
      {...drawerRowAttributes}
      className={cn('relative flex cursor-action items-center', drawerRowClass, className)}
      {...properties}
    >
      <span className='shrink-0 text-foreground'>{label}</span>
      <span className='ml-auto flex min-w-0 items-center gap-1.5 truncate text-muted-foreground'>{value}</span>
      <ChevronRight aria-hidden className='-mr-1 shrink-0 text-muted-foreground' />
    </ButtonBase>
  );
}

type FileIconComponent = NonNullable<ExportSource['FileIcon']>;

type GeometryUnitEntry = {
  entryPath: string;
};

// =============================================================================
// Sub-components
// =============================================================================

const cuGroupedItemsCache = new WeakMap<GeometryUnitEntry[], Array<{ name: string; items: GeometryUnitEntry[] }>>();

function getCuGroupedItems(entries: GeometryUnitEntry[]): Array<{ name: string; items: GeometryUnitEntry[] }> {
  let cached = cuGroupedItemsCache.get(entries);
  if (!cached) {
    cached = [{ name: '', items: entries }];
    cuGroupedItemsCache.set(entries, cached);
  }
  return cached;
}

const getCuValue = (entry: GeometryUnitEntry): string => entry.entryPath;

function GeometryUnitSelector({
  entries,
  selectedEntryPath,
  mainEntryPath,
  onSelect,
  FileIcon: EntryIcon,
  isRow = false,
}: {
  readonly entries: GeometryUnitEntry[];
  readonly selectedEntryPath: string;
  readonly mainEntryPath: string;
  readonly onSelect: (entryPath: string) => void;
  readonly FileIcon: FileIconComponent;
  /** Draw it as a row of the phone pane's card. */
  readonly isRow?: boolean;
}) {
  const renderLabel = useCallback(
    (item: GeometryUnitEntry, selectedItem: GeometryUnitEntry | undefined) => (
      <span className='flex w-full items-center justify-between gap-2'>
        <span className='flex min-w-0 items-center gap-2'>
          <EntryIcon filename={item.entryPath} className='size-3.5 shrink-0' />
          <span className='flex min-w-0 flex-col'>
            <span className='truncate text-sm'>{item.entryPath}</span>
            {item.entryPath === mainEntryPath && <span className='text-[10px] text-muted-foreground'>Main</span>}
          </span>
        </span>
        {selectedItem?.entryPath === item.entryPath ? <Check className='size-3.5 shrink-0' /> : null}
      </span>
    ),
    [EntryIcon, mainEntryPath],
  );

  const fileValue = (
    <>
      {selectedEntryPath ? <EntryIcon filename={selectedEntryPath} className='size-3.5 shrink-0' /> : null}
      <span className='truncate'>{selectedEntryPath === '' ? 'No source file' : selectedEntryPath}</span>
    </>
  );

  if (isRow && entries.length <= 1) {
    /* Nothing to choose: the row only names the file. */
    return (
      <div
        role='group'
        aria-label='File to export'
        {...drawerRowAttributes}
        className={cn('relative flex items-center', drawerRowClass)}
      >
        <span className='shrink-0 text-foreground'>File</span>
        <span className='ml-auto flex min-w-0 items-center gap-1.5 text-muted-foreground'>{fileValue}</span>
      </div>
    );
  }

  if (entries.length <= 1) {
    return (
      <div className='space-y-1.5'>
        <p className='text-xs font-medium text-muted-foreground'>File to export</p>
        {/* Nothing to choose: the field the picker would be, naming the one file (Rule 4's field-shaped trigger). */}
        <FieldTrigger isReadOnly aria-label='File to export'>
          {selectedEntryPath ? <EntryIcon filename={selectedEntryPath} className='size-3.5 shrink-0' /> : null}
          <span className='truncate'>{selectedEntryPath === '' ? 'No source file' : selectedEntryPath}</span>
          {selectedEntryPath === mainEntryPath && selectedEntryPath ? (
            <span className='ml-auto shrink-0 text-[10px] text-muted-foreground'>Main</span>
          ) : null}
        </FieldTrigger>
      </div>
    );
  }

  const groupedItems = getCuGroupedItems(entries);
  const defaultValue = entries.find((entry) => entry.entryPath === selectedEntryPath);

  if (isRow) {
    return (
      <ComboBoxResponsive<GeometryUnitEntry>
        groupedItems={groupedItems}
        renderLabel={renderLabel}
        getValue={getCuValue}
        value={defaultValue}
        searchPlaceHolder='Filter files…'
        title='File to export'
        description='Choose which file to export geometry from.'
        onSelect={onSelect}
      >
        <ExportDrawerRow label='File' value={fileValue} aria-label={`File to export, ${selectedEntryPath}`} />
      </ComboBoxResponsive>
    );
  }

  return (
    <div className='space-y-1.5'>
      <p className='text-xs font-medium text-muted-foreground'>File to export</p>
      <ComboBoxResponsive<GeometryUnitEntry>
        key={mainEntryPath}
        groupedItems={groupedItems}
        renderLabel={renderLabel}
        getValue={getCuValue}
        value={defaultValue}
        placeholder='Select file'
        searchPlaceHolder='Filter files…'
        title='Select geometry unit'
        description='Choose which file to export geometry from.'
        popoverProperties={{ className: 'w-[min(100vw-2rem,280px)]' }}
        onSelect={onSelect}
      >
        <FieldTrigger aria-label={`File to export, ${selectedEntryPath}`}>
          <EntryIcon filename={selectedEntryPath} className='size-3.5 shrink-0' />
          <span className='truncate'>{selectedEntryPath}</span>
        </FieldTrigger>
      </ComboBoxResponsive>
    </div>
  );
}

function getFormatInfo(format: FileExtension): { name: string; description: string } | undefined {
  return format in formatConfigurations ? formatConfigurations[format] : undefined;
}

/** Formats listed in the format picker; the rest open from its "More formats" row. */
const commonExportFormatSet: ReadonlySet<FileExtension> = new Set<FileExtension>(commonExportFormats);

const getFormatValue = (entry: ExportFormatEntry): string => exportTargetOf(entry);

/** The format's full name, unless it only repeats the extension (STEP). */
function formatDescription(format: FileExtension): string | undefined {
  const name = getFormatInfo(format)?.name;
  return name === format.toUpperCase() ? undefined : name;
}

/** The entry's description: its export's title, when it stands for one export of a shared extension. */
function entryDescription(entry: ExportFormatEntry): string | undefined {
  return entry.exportId === undefined ? formatDescription(entry.format) : (entry.title ?? entry.exportId);
}

const getFormatKeywords = (entry: ExportFormatEntry): readonly string[] => {
  const name = getFormatInfo(entry.format)?.name;
  return [
    ...(name ? [name] : []),
    ...(entry.exportId === undefined ? [] : [entry.exportId, ...(entry.title ? [entry.title] : [])]),
  ];
};

function FormatLabel({
  entry,
  isSelected,
  FileIcon: FormatIcon,
}: {
  readonly entry: ExportFormatEntry;
  readonly isSelected: boolean;
  readonly FileIcon: FileIconComponent;
}) {
  const { format } = entry;
  return (
    <span className='flex w-full min-w-0 items-center gap-2'>
      <FormatIcon filename={`file.${format}`} className='size-3.5 shrink-0' />
      <span className='shrink-0 uppercase'>{format}</span>
      <span className='min-w-0 flex-1 truncate text-xs text-muted-foreground'>{entryDescription(entry)}</span>
      {isSelected ? <Check className='size-3.5 shrink-0' /> : null}
    </span>
  );
}

function FormatSelector({
  formats,
  selectedFormat,
  onSelect,
  FileIcon: FormatIcon,
  isRow = false,
}: {
  readonly formats: readonly ExportFormatEntry[];
  readonly selectedFormat: ExportTarget | undefined;
  readonly onSelect: (target: ExportTarget) => void;
  readonly FileIcon: FileIconComponent;
  /** Draw it as a row of the phone pane's card; its formats push a page. */
  readonly isRow?: boolean;
}) {
  const [isOpen, setIsOpen] = useState(false);

  const { commonGroups, moreGroups } = useMemo(() => {
    const hasCommonFormat = formats.some(({ format }) => commonExportFormatSet.has(format));
    // Without any common format to lead with, every format stays in the first list.
    const isCommon = (format: FileExtension): boolean => !hasCommonFormat || commonExportFormatSet.has(format);
    return {
      commonGroups: groupExportFormatsByFidelity(formats.filter(({ format }) => isCommon(format))),
      moreGroups: groupExportFormatsByFidelity(formats.filter(({ format }) => !isCommon(format))),
    };
  }, [formats]);

  const selectedEntry = formats.find((entry) => exportTargetOf(entry) === selectedFormat);
  const isMoreSelected = moreGroups.some(({ items }) =>
    items.some((entry) => exportTargetOf(entry) === selectedFormat),
  );

  const renderLabel = useCallback(
    (item: ExportFormatEntry, selectedItem: ExportFormatEntry | undefined) => (
      <FormatLabel
        entry={item}
        isSelected={selectedItem !== undefined && exportTargetOf(item) === exportTargetOf(selectedItem)}
        FileIcon={FormatIcon}
      />
    ),
    [FormatIcon],
  );

  const handleSelect = useCallback(
    (value: string) => {
      setIsOpen(false);
      onSelect(value);
    },
    [onSelect],
  );

  /* The less common formats are a view of the same list, opened from its own row in its own card: the list draws
     the row, so it is a drawer row on a phone and a menu row on a desktop, never one of this pane's own. */
  const moreFormatsView: ReadonlyArray<ComboBoxSubView<ExportFormatEntry>> = useMemo(
    () =>
      moreGroups.length > 0
        ? [
            {
              id: 'more-formats',
              title: 'More formats',
              label: (
                <>
                  <span className='flex-1 text-left'>More formats</span>
                  {isMoreSelected && selectedEntry ? (
                    <span className='text-xs text-muted-foreground'>{exportTargetLabel(selectedEntry)}</span>
                  ) : null}
                </>
              ),
              groupedItems: moreGroups,
              isSearchEnabled: 'auto',
            },
          ]
        : [],
    [moreGroups, isMoreSelected, selectedEntry],
  );

  return (
    <ComboBoxResponsive<ExportFormatEntry>
      groupedItems={commonGroups}
      renderLabel={renderLabel}
      getValue={getFormatValue}
      getKeywords={getFormatKeywords}
      value={selectedEntry}
      isOpen={isOpen}
      title='Export format'
      description='Choose the format to export.'
      searchPlaceHolder='Filter formats…'
      isSearchEnabled={false}
      popoverProperties={{ align: 'start', className: 'w-(--radix-popover-trigger-width) min-w-56' }}
      subViews={moreFormatsView}
      onOpenChange={setIsOpen}
      onSelect={handleSelect}
    >
      {isRow ? (
        <ExportDrawerRow
          label='Format'
          aria-label={selectedEntry ? `Export format, ${exportTargetLabel(selectedEntry)}` : 'Export format'}
          value={
            selectedEntry ? (
              <>
                <FormatIcon filename={`file.${selectedEntry.format}`} className='size-3.5 shrink-0' />
                <span className='shrink-0 uppercase'>{selectedEntry.format}</span>
              </>
            ) : (
              'Select a format'
            )
          }
        />
      ) : (
        <FieldTrigger aria-label='Export format' isPlaceholder={!selectedEntry}>
          {selectedEntry ? (
            <>
              <FormatIcon filename={`file.${selectedEntry.format}`} className='size-3.5 shrink-0' />
              <span className='shrink-0 uppercase'>{selectedEntry.format}</span>
              <span className='truncate text-muted-foreground'>{entryDescription(selectedEntry)}</span>
            </>
          ) : (
            'Select a format'
          )}
        </FieldTrigger>
      )}
    </ComboBoxResponsive>
  );
}

function ExportFormatSettings({
  entry,
  formatContent,
  formatOptions,
  optionStore,
  lengthDisplaySymbol,
  onError,
  onContentChange,
  onOptionsChange,
  isPushed = false,
}: {
  readonly entry: ExportFormatEntry;
  readonly formatContent: RuntimeContentInput;
  readonly formatOptions: Record<string, unknown>;
  readonly optionStore: ExportOptionStore | undefined;
  readonly lengthDisplaySymbol: LengthSymbol;
  readonly onError: ((message: string) => void) | undefined;
  readonly onContentChange: (target: ExportTarget, content: RuntimeContentInput) => void;
  readonly onOptionsChange: (target: ExportTarget, options: Record<string, unknown>) => void;
  /** A row of the phone pane's card that pushes the options as a page, each group and choice pushing again. */
  readonly isPushed?: boolean;
}) {
  const { provider, content, exportOptions } = entry;
  // An export ID keeps its own options: a board's bill of materials and pick-and-place file share no CSV settings.
  const format = exportTargetOf(entry);
  const hasDualSchemas = Boolean(content && exportOptions);
  const isModified = Object.keys(formatContent).length > 0 || Object.keys(formatOptions).length > 0;
  const [isPageOpen, setIsPageOpen] = useState(false);
  const rowReference = useRef<HTMLButtonElement>(null);

  const forms = (
    <>
      {content ? (
        <ExportSchemaForm
          idPrefix={`${rjsfIdPrefix}-${format}-content`}
          provider={provider}
          configuration={`export/${format}/content`}
          optionStore={optionStore}
          label='Content'
          shouldShowLabel={hasDualSchemas}
          resolved={content}
          lengthDisplaySymbol={lengthDisplaySymbol}
          value={{ ...formatContent }}
          onError={onError}
          onChange={(next) => {
            onContentChange(format, runtimeContentFromRecord(next));
          }}
        />
      ) : null}
      {exportOptions ? (
        <ExportSchemaForm
          idPrefix={`${rjsfIdPrefix}-${format}-options`}
          provider={provider}
          configuration={`export/${format}/options`}
          optionStore={optionStore}
          label='Format options'
          shouldShowLabel={hasDualSchemas}
          className={cn(hasDualSchemas && !isPushed && 'border-t border-border/70')}
          resolved={exportOptions}
          lengthDisplaySymbol={lengthDisplaySymbol}
          value={formatOptions}
          onError={onError}
          onChange={(next) => {
            onOptionsChange(format, next);
          }}
        />
      ) : null}
    </>
  );

  if (isPushed) {
    const status = isModified ? 'Modified' : 'Defaults';
    return (
      <>
        <ExportDrawerRow
          ref={rowReference}
          label='Export options'
          value={status}
          aria-label={`Export options ${status}`}
          aria-haspopup='dialog'
          aria-expanded={isPageOpen}
          onClick={() => {
            setIsPageOpen(true);
          }}
        />
        {isPageOpen ? (
          <DrawerPushPage
            data-slot='export-options-page'
            title='Export options'
            returnFocus={() => rowReference.current ?? undefined}
            onBack={() => {
              setIsPageOpen(false);
            }}
          >
            <div className={parameterPushPageBodyClass}>{forms}</div>
          </DrawerPushPage>
        ) : null}
      </>
    );
  }

  return (
    <Collapsible className='overflow-hidden rounded-lg border border-border bg-background'>
      <CollapsibleTrigger className='group/collapsible flex h-8 w-full items-center justify-between rounded-lg px-2 text-left transition-colors duration-150 hover:bg-accent data-[state=open]:rounded-b-none data-[state=open]:bg-accent motion-reduce:transition-none pointer-coarse:min-h-touch-row'>
        <h3 className='min-w-0 flex-1 truncate text-[13px] font-medium text-foreground'>Export options</h3>
        <span className='mr-2 shrink-0 text-xs text-muted-foreground'>{isModified ? 'Modified' : 'Defaults'}</span>
        <ChevronRight className='size-3 text-muted-foreground transition-transform duration-150 ease-out group-data-[state=open]/collapsible:rotate-90 motion-reduce:transition-none' />
      </CollapsibleTrigger>
      <CollapsibleContent
        className='overflow-hidden border-t border-border px-0 py-0 [--param-field-h:1.5rem] data-[state=closed]:animate-collapsible-up data-[state=open]:animate-collapsible-down motion-reduce:animate-none pointer-coarse:[--param-field-h:2.5rem] max-md:pointer-coarse:[--param-field-h:var(--control-size)] pointer-coarse:[&_input]:text-base'
        style={
          {
            '--param-field-radius': 'var(--radius-md)',
            '--param-field-color': 'var(--color-muted-foreground)',
            '--param-field-color-focus': 'var(--color-foreground)',
          } as React.CSSProperties
        }
      >
        {forms}
      </CollapsibleContent>
    </Collapsible>
  );
}

function entryWithSettings(entry: ExportFormatEntry | undefined): ExportFormatEntry | undefined {
  return entry?.content !== undefined || entry?.exportOptions !== undefined ? entry : undefined;
}

function formatButtonLabel(
  selectedEntry: ExportFormatEntry | undefined,
  isExporting: boolean,
  hasDestination: boolean,
): string {
  if (isExporting) {
    return 'Exporting…';
  }

  if (selectedEntry === undefined) {
    return 'Select a format to export';
  }

  if (!hasDestination) {
    return 'Select a destination';
  }

  return `Export ${exportTargetLabel(selectedEntry)}`;
}

type ExportStatus = Readonly<{ tone: 'success' | 'error'; message: string }>;

function DestinationSection({
  isCard = false,
  hasDownload,
  hasProject,
  isDestinationFixed,
  shouldDownload,
  shouldSaveToProject,
  isExportDisabled,
  exportLabel,
  status,
  onDownloadToggle,
  onSaveToggle,
  onExport,
}: {
  /** Draw it as a drawer card, as the phone pane's other rows are. */
  readonly isCard?: boolean;
  readonly hasDownload: boolean;
  readonly hasProject: boolean;
  readonly isDestinationFixed: boolean;
  readonly shouldDownload: boolean;
  readonly shouldSaveToProject: boolean;
  readonly isExportDisabled: boolean;
  readonly exportLabel: string;
  readonly status: ExportStatus | undefined;
  readonly onDownloadToggle: (checked: boolean | 'indeterminate') => void;
  readonly onSaveToggle: (checked: boolean | 'indeterminate') => void;
  readonly onExport: () => void;
}): ReactElement {
  const footer = (
    <div data-slot='export-action-footer' className={isCard ? undefined : 'p-3'}>
      <Button className='w-full whitespace-normal' size='sm' disabled={isExportDisabled} onClick={onExport}>
        <Download />
        <span className='min-w-0 wrap-break-word'>{exportLabel}</span>
      </Button>
      {status ? (
        <p
          role={status.tone === 'error' ? 'alert' : 'status'}
          className={cn('mt-2 text-xs', status.tone === 'error' ? 'text-destructive' : 'text-muted-foreground')}
        >
          {status.message}
        </p>
      ) : null}
    </div>
  );
  if (isCard) {
    /* A phone's destinations are the shared drawer card's checkbox rows (Rule 5): each whole row toggles, its text and
       divider line up with the rows of the card above, and the Export action stands under the card, not in it. */
    return (
      <section aria-label='Destination' className='flex flex-col'>
        <DrawerGroupLabel role='heading' aria-level={2} className='mx-0'>
          Destination
        </DrawerGroupLabel>
        <DrawerGroup className='mx-0'>
          {hasDownload ? (
            <DrawerCheckboxRow
              isChecked={shouldDownload}
              isDisabled={isDestinationFixed}
              onIsCheckedChange={onDownloadToggle}
            >
              Download to disk
            </DrawerCheckboxRow>
          ) : null}
          {hasProject ? (
            <DrawerCheckboxRow
              isChecked={shouldSaveToProject}
              isDisabled={isDestinationFixed}
              onIsCheckedChange={onSaveToggle}
            >
              Save to project
            </DrawerCheckboxRow>
          ) : null}
        </DrawerGroup>
        <div className='mt-4'>{footer}</div>
      </section>
    );
  }
  return (
    <section aria-label='Destination' className='overflow-hidden rounded-xl border border-border bg-card'>
      <h2 className='border-b px-3 py-2 text-[13px] font-medium text-foreground'>Destination</h2>
      <div className='divide-y divide-border'>
        {hasDownload ? (
          <div className='flex min-h-9 items-center gap-2 px-3 py-2 transition-colors hover:bg-accent/50'>
            <Checkbox
              id='download-to-disk'
              checked={shouldDownload}
              disabled={isDestinationFixed}
              onCheckedChange={onDownloadToggle}
            />
            <Label
              htmlFor='download-to-disk'
              className='flex-1 cursor-action rounded-sm text-sm leading-none font-normal peer-disabled:cursor-not-allowed peer-disabled:opacity-70 pointer-coarse:min-h-6'
            >
              Download to disk
            </Label>
          </div>
        ) : null}

        {hasProject ? (
          <div className='flex min-h-9 items-center gap-2 px-3 py-2 transition-colors hover:bg-accent/50'>
            <Checkbox
              id='save-to-project'
              checked={shouldSaveToProject}
              disabled={isDestinationFixed}
              onCheckedChange={onSaveToggle}
            />
            <Label
              htmlFor='save-to-project'
              className='flex-1 cursor-action rounded-sm text-sm leading-none font-normal peer-disabled:cursor-not-allowed peer-disabled:opacity-70 pointer-coarse:min-h-6'
            >
              Save to project
            </Label>
          </div>
        ) : null}

        {footer}
      </div>
    </section>
  );
}

/**
 * What the pane shows while an entry with geometry offers no formats: that they are still loading, or why they could
 * not be listed, with a retry when asking again can help.
 *
 * @param props - The entry and why its formats are missing, when that is known.
 * @returns The notice.
 */
function FormatsNotice({
  entryPath,
  unavailable,
}: Readonly<{
  entryPath: string;
  unavailable: ExportUnavailable | undefined;
}>): ReactElement {
  if (unavailable === undefined) {
    return (
      <PanelEmptyState
        icon={Info}
        title='Export formats are still loading'
        description={
          <>Formats for {entryPath === '' ? 'this file' : entryPath} will appear when its kernel is ready.</>
        }
        role='status'
        aria-label='Export formats are still loading'
        aria-busy='true'
        className='m-0 h-auto min-h-40 flex-1 rounded-xl border bg-card'
      />
    );
  }
  const { message, retry } = unavailable;
  return (
    <PanelEmptyState
      icon={OctagonAlert}
      iconClassName='text-feature'
      title='Export formats could not be loaded'
      description={message}
      role='alert'
      aria-label='Export formats could not be loaded'
      className='m-0 h-auto min-h-40 flex-1 rounded-xl border bg-card'
    >
      {retry === undefined ? null : (
        <Button variant='outline' size='sm' onClick={retry}>
          Retry
        </Button>
      )}
    </PanelEmptyState>
  );
}

/**
 * Preferences kept for as long as the pane is mounted, for a host that keeps none.
 *
 * @returns The preferences and their writer.
 */
function useMountedExportPreferences(): ExportPreferencesState {
  const [preferences, setPreferences] = useState<ExportPreferences>(defaultExportPreferences);
  return useMemo(() => [preferences, setPreferences, { retry: () => undefined }] as const, [preferences]);
}

/**
 * The person's own export settings, kept across projects: the format Settings names as preferred, and the format last
 * chosen or exported in any project.
 *
 * The last-used format is where this pane starts, not a live value: it is read once, when the project's kept choice has
 * loaded, so a format picked in another tab never changes this one. The preferred format stays live, so a change in
 * Settings shows. While the project's kept choice loads, neither is offered, so a project that chose its own format
 * never shows another one first.
 *
 * @param usePaneSetting - The host's pane settings.
 * @param isLoading - Whether the project's kept choice is still loading.
 * @returns The candidates for the starting format, and the last-used format's writer.
 */
function usePersonExportFormats(
  usePaneSetting: UsePaneSetting,
  isLoading: boolean,
): Readonly<{
  preferred: FileExtension | undefined;
  last: FileExtension | undefined;
  setLastFormat: (format: FileExtension | undefined) => void;
}> {
  const [preferredFormat] = usePaneSetting(exportPaneSettings.preferredFormat);
  const [lastFormat, setLastFormat] = usePaneSetting(exportPaneSettings.lastFormat);
  const [startingLastFormat, setStartingLastFormat] = useState<{ readonly format: FileExtension | undefined }>();
  if (startingLastFormat === undefined && !isLoading) {
    setStartingLastFormat({ format: lastFormat });
  }
  if (isLoading) {
    return { preferred: undefined, last: undefined, setLastFormat };
  }
  return {
    preferred: preferredFormat,
    last: startingLastFormat === undefined ? lastFormat : startingLastFormat.format,
    setLastFormat,
  };
}

/**
 * Props of {@link ExportPane}.
 *
 * @public
 */
export type ExportPaneProps = Readonly<{
  /** Whether the pane is on screen; the selected entry's geometry is claimed only while it is. Defaults to `true`. */
  isShown?: boolean;
}>;

/**
 * The Export pane body, drawn from the host's units and its {@link ExportSource}.
 *
 * @param props - Whether the pane is shown.
 * @returns The pane, or an empty slot when the host offers no export source.
 * @public
 */
export function ExportPane(props: ExportPaneProps = {}): React.JSX.Element {
  const host = useWorkbenchPanesHost();
  const source = host.export;
  return source ? <ExportPaneBody {...props} source={source} /> : <div data-slot='export-pane' />;
}

function ExportPaneBody({ isShown = true, source }: ExportPaneProps & { readonly source: ExportSource }): ReactElement {
  const host = useWorkbenchPanesHost();
  const units = host.useUnits();
  const { claimUnits } = host;
  const EntryIcon = source.FileIcon ?? FormatFileIcon;
  const mainEntryPath = units[0]?.entryPath ?? '';

  const cuEntries = useMemo<GeometryUnitEntry[]>(() => units.map(({ entryPath }) => ({ entryPath })), [units]);

  const [selectedEntryPath, setSelectedEntryPath] = useState(mainEntryPath);

  useEffect(() => {
    queueMicrotask(() => {
      setSelectedEntryPath(mainEntryPath);
    });
  }, [mainEntryPath]);

  useEffect(() => {
    if (!cuEntries.some((entry) => entry.entryPath === selectedEntryPath)) {
      queueMicrotask(() => {
        setSelectedEntryPath(mainEntryPath);
      });
    }
  }, [cuEntries, selectedEntryPath, mainEntryPath]);

  useEffect(() => {
    if (!isShown || !selectedEntryPath) {
      return undefined;
    }
    return claimUnits?.([selectedEntryPath]);
  }, [claimUnits, isShown, selectedEntryPath]);

  const mainGraphics = units[0]?.graphicsRef;
  const lengthDisplaySymbol = useSelector(mainGraphics, (state) => state?.context.displayUnits.length.symbol) ?? 'mm';

  const entryState = source.useEntry(selectedEntryPath);
  const availableFormats = entryState.formats ?? [];

  const usePreferences = source.usePreferences ?? useMountedExportPreferences;
  const [preferences, persistPreferences, preferenceHealth] = usePreferences();
  const [isExporting, setIsExporting] = useState(false);
  const [status, setStatus] = useState<ExportStatus>();
  /* On a phone the pane is a docked drawer: its pickers and options are card rows that push pages (OP19, OP93). */
  const isPushed = useCanPushParameterPages();

  const personFormats = usePersonExportFormats(
    host.usePaneSetting ?? useMountedPaneSetting,
    preferenceHealth.isLoading === true,
  );
  const { setLastFormat } = personFormats;

  const { formatContent, formatOptions } = preferences;
  /* One format per export: the project's kept choice (a list from before keeps its first target the entry still
     offers), else the person's preferred format, else the one they last used. */
  const offeredTargets = useMemo(
    () => new Set(availableFormats.map((entry) => exportTargetOf(entry))),
    [availableFormats],
  );
  const selectedFormat = resolveInitialExportFormat(
    { project: preferences.selectedFormats, preferred: personFormats.preferred, last: personFormats.last },
    offeredTargets,
  );
  const selectedEntry = availableFormats.find((entry) => exportTargetOf(entry) === selectedFormat);
  /* The person's formats are extensions: a pick or export of an entry that names an export ID (one of several CSV files)
     leaves the last format as it was. */
  const rememberLastFormat = useCallback(
    (target: ExportTarget) => {
      const entry = availableFormats.find((each) => exportTargetOf(each) === target);
      if (entry !== undefined && entry.exportId === undefined) {
        setLastFormat(entry.format);
      }
    },
    [availableFormats, setLastFormat],
  );
  const offersDownload = source.destinations.includes('download');
  const offersProject = source.destinations.includes('project');
  const isDestinationFixed = source.destinations.length === 1;
  const shouldDownload = offersDownload && (isDestinationFixed || preferences.shouldDownload);
  const shouldSaveToProject = offersProject && (isDestinationFixed || preferences.shouldSaveToProject);

  const hasDestination = shouldDownload || shouldSaveToProject;

  const notify = useMemo(
    () =>
      source.notices ?? {
        success: (message: string) => {
          setStatus({ tone: 'success', message });
        },
        error: (message: string) => {
          setStatus({ tone: 'error', message });
        },
      },
    [source.notices],
  );

  const handleFormatSelect = useCallback(
    (format: ExportTarget) => {
      persistPreferences({ ...preferences, selectedFormats: [format] });
      rememberLastFormat(format);
    },
    [preferences, persistPreferences, rememberLastFormat],
  );

  const handleOptionsChange = useCallback(
    (format: ExportTarget, options: Record<string, unknown>) => {
      persistPreferences({
        ...preferences,
        formatOptions: { ...preferences.formatOptions, [format]: options },
      });
    },
    [preferences, persistPreferences],
  );

  const handleContentChange = useCallback(
    (format: ExportTarget, content: RuntimeContentInput) => {
      persistPreferences({
        ...preferences,
        formatContent: { ...preferences.formatContent, [format]: content },
      });
    },
    [preferences, persistPreferences],
  );

  const knownFormats = entryState.formats;
  useEffect(() => {
    if (knownFormats === undefined) {
      return;
    }

    let changed = false;
    const nextOptions = { ...formatOptions };
    const nextContent = { ...formatContent };
    const entryOf = (format: string) => knownFormats.find((entry) => exportTargetOf(entry) === format);

    for (const [format, options] of Object.entries(formatOptions)) {
      const entry = entryOf(format);
      if (!entry) {
        Reflect.deleteProperty(nextOptions, format);
        changed = true;
        continue;
      }
      const sanitized = sanitizeFormDelta(entry.exportOptions?.schema ?? {}, options ?? {});
      if (JSON.stringify(sanitized) !== JSON.stringify(options)) {
        nextOptions[format] = sanitized;
        changed = true;
      }
    }

    for (const [format, content] of Object.entries(formatContent)) {
      const entry = entryOf(format);
      if (!entry?.content) {
        Reflect.deleteProperty(nextContent, format);
        changed = true;
        continue;
      }
      const sanitized = runtimeContentFromRecord(sanitizeFormDelta(entry.content.schema, { ...content }));
      if (JSON.stringify(sanitized) !== JSON.stringify(content)) {
        nextContent[format] = sanitized;
        changed = true;
      }
    }

    if (changed) {
      persistPreferences({
        ...preferences,
        formatContent: nextContent,
        formatOptions: nextOptions,
      });
    }
  }, [formatContent, formatOptions, knownFormats, persistPreferences, preferences]);

  const handleDownloadToggle = useCallback(
    (checked: boolean | 'indeterminate') => {
      persistPreferences({ ...preferences, shouldDownload: checked === true });
    },
    [preferences, persistPreferences],
  );

  const handleSaveToggle = useCallback(
    (checked: boolean | 'indeterminate') => {
      persistPreferences({
        ...preferences,
        shouldSaveToProject: checked === true,
      });
    },
    [preferences, persistPreferences],
  );

  const handleExport = useCallback(async () => {
    if (selectedFormat === undefined || !hasDestination) {
      return;
    }
    setIsExporting(true);
    setStatus(undefined);
    try {
      const { succeeded, failed } = await source.export({
        entryPath: selectedEntryPath,
        formats: [selectedFormat],
        formatOptions,
        formatContent,
        download: shouldDownload,
        saveToProject: shouldSaveToProject,
        zipMultiple: false,
      });
      const label = (targets: readonly ExportTarget[]) =>
        targets
          .map((target) => {
            const entry = availableFormats.find((candidate) => exportTargetOf(candidate) === target);
            return entry ? exportTargetLabel(entry) : target.toUpperCase();
          })
          .join(', ');
      if (succeeded.length > 0) {
        notify.success(`Exported ${label(succeeded)}`);
      }
      if (succeeded.includes(selectedFormat)) {
        // What was exported is what was last used, even when the project's kept choice or a default selected it.
        rememberLastFormat(selectedFormat);
      }
      if (failed.length > 0) {
        notify.error(`Failed to export ${label(failed)}`);
      }
    } catch (error) {
      notify.error(error instanceof Error ? error.message : 'Export failed');
    } finally {
      setIsExporting(false);
    }
  }, [
    availableFormats,
    formatContent,
    formatOptions,
    hasDestination,
    notify,
    selectedEntryPath,
    selectedFormat,
    rememberLastFormat,
    shouldDownload,
    shouldSaveToProject,
    source,
  ]);

  const settingsEntry = entryWithSettings(selectedEntry);

  return (
    <PaneSurface>
      <div data-slot='export-panel-body' className='flex size-full min-h-0 flex-col overflow-hidden bg-sidebar'>
        {preferenceHealth.error ? (
          <div
            role='alert'
            aria-label='Export settings unavailable'
            className='flex shrink-0 items-center justify-between gap-2 border-b px-3 py-2 text-xs'
          >
            <span>{preferenceHealth.error}</span>
            <Button variant='ghost' size='sm' aria-label='Retry export settings' onClick={preferenceHealth.retry}>
              Retry
            </Button>
          </div>
        ) : null}
        <div
          data-slot='export-scroll-body'
          className={cn(
            'min-h-0 flex-1 scroll-shadows-y overflow-y-auto p-2 [--scroll-fade-end:transparent] [--scroll-fade-size:28px]',
            /* A phone's cards sit 16px from the drawer's sides and from each other (Rule 5). */
            isPushed && 'p-4',
          )}
        >
          <div className={cn('flex min-h-full flex-col', isPushed ? 'gap-4' : 'gap-2')}>
            {isPushed ? (
              <DrawerGroup aria-label='Export' role='group' className='mx-0'>
                <GeometryUnitSelector
                  isRow
                  entries={cuEntries}
                  selectedEntryPath={selectedEntryPath}
                  mainEntryPath={mainEntryPath}
                  FileIcon={EntryIcon}
                  onSelect={setSelectedEntryPath}
                />
                {entryState.hasGeometry && availableFormats.length > 0 ? (
                  <>
                    <FormatSelector
                      isRow
                      formats={availableFormats}
                      selectedFormat={selectedFormat}
                      FileIcon={EntryIcon}
                      onSelect={handleFormatSelect}
                    />
                    {settingsEntry ? (
                      <ExportFormatSettings
                        key={exportTargetOf(settingsEntry)}
                        isPushed
                        entry={settingsEntry}
                        formatContent={formatContent[exportTargetOf(settingsEntry)] ?? {}}
                        formatOptions={formatOptions[exportTargetOf(settingsEntry)] ?? {}}
                        optionStore={source.optionStore}
                        lengthDisplaySymbol={lengthDisplaySymbol}
                        onError={source.notices?.error}
                        onContentChange={handleContentChange}
                        onOptionsChange={handleOptionsChange}
                      />
                    ) : null}
                  </>
                ) : null}
              </DrawerGroup>
            ) : (
              <section aria-label='Source' className='overflow-hidden rounded-xl border border-border bg-card'>
                <h2 className='border-b px-3 py-2 text-[13px] font-medium text-foreground'>Source</h2>
                <div className='p-3'>
                  <GeometryUnitSelector
                    entries={cuEntries}
                    selectedEntryPath={selectedEntryPath}
                    mainEntryPath={mainEntryPath}
                    FileIcon={EntryIcon}
                    onSelect={setSelectedEntryPath}
                  />
                </div>
              </section>
            )}

            {entryState.hasGeometry ? (
              availableFormats.length > 0 ? (
                <>
                  {isPushed ? null : (
                    <section aria-label='Format' className='overflow-hidden rounded-xl border border-border bg-card'>
                      <h2 className='border-b px-3 py-2 text-[13px] font-medium text-foreground'>Format</h2>
                      <div className='flex flex-col gap-3 p-3'>
                        <FormatSelector
                          formats={availableFormats}
                          selectedFormat={selectedFormat}
                          FileIcon={EntryIcon}
                          onSelect={handleFormatSelect}
                        />

                        {settingsEntry ? (
                          <ExportFormatSettings
                            key={exportTargetOf(settingsEntry)}
                            entry={settingsEntry}
                            formatContent={formatContent[exportTargetOf(settingsEntry)] ?? {}}
                            formatOptions={formatOptions[exportTargetOf(settingsEntry)] ?? {}}
                            optionStore={source.optionStore}
                            lengthDisplaySymbol={lengthDisplaySymbol}
                            onError={source.notices?.error}
                            onContentChange={handleContentChange}
                            onOptionsChange={handleOptionsChange}
                          />
                        ) : null}
                      </div>
                    </section>
                  )}

                  <DestinationSection
                    isCard={isPushed}
                    hasDownload={offersDownload}
                    hasProject={offersProject}
                    isDestinationFixed={isDestinationFixed}
                    shouldDownload={shouldDownload}
                    shouldSaveToProject={shouldSaveToProject}
                    isExportDisabled={selectedFormat === undefined || isExporting || !hasDestination}
                    exportLabel={formatButtonLabel(selectedEntry, isExporting, hasDestination)}
                    status={status}
                    onDownloadToggle={handleDownloadToggle}
                    onSaveToggle={handleSaveToggle}
                    onExport={handleExport}
                  />
                </>
              ) : (
                <FormatsNotice entryPath={selectedEntryPath} unavailable={entryState.unavailable} />
              )
            ) : (
              <PanelEmptyState
                icon={Info}
                title='No geometry to export for this file'
                description={
                  <>
                    Generate or compute geometry for {selectedEntryPath === '' ? 'this file' : selectedEntryPath} to
                    enable export options.
                  </>
                }
                className='m-0 h-auto min-h-40 flex-1 rounded-xl border bg-card'
              />
            )}
          </div>
        </div>
      </div>
    </PaneSurface>
  );
}
