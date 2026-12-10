import { createContext, Fragment, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Box, CopyMinus, CopyPlus, FileCode, Layers, RotateCcw, SlidersHorizontal } from 'lucide-react';
import { CloseIcon } from '@taucad/ui/components/close-icon';
import { MoreIcon } from '@taucad/ui/components/more-icon';
import { useSelector } from '@xstate/react';
import type { PaneviewApi, PaneviewPanelApi } from 'dockview-react';
import type { ParameterManifest, ParameterSetOutcome } from '@taucad/parameters';
import { fileParameterEntrySchema, getActiveGroupValues } from '@taucad/types';
import type { FileParameterEntry } from '@taucad/types';
import { Button } from '@taucad/ui/components/button';
import { ComboBoxResponsive } from '@taucad/ui/components/combobox-responsive';
import { ControlSurface } from '@taucad/ui/components/control-surface';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@taucad/ui/components/context-menu';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@taucad/ui/components/dropdown-menu';
import { ModifiedIndicator } from '@taucad/ui/components/modified-indicator';
import { PanelEmptyState } from '@taucad/ui/components/panel-empty-state';
import { SearchInput } from '@taucad/ui/components/search-input';
import { PaneSearchRegion } from '@taucad/ui/components/pane-search';
import { cn } from '@taucad/ui/utils/cn';
import { hasJsonSchemaObjectProperties } from '@taucad/utils/schema';
import { Parameters } from '@taucad/viewer/parameters/parameters';
import type { ParameterCommit, ParameterEdit } from '@taucad/viewer/parameters/rjsf-context';
import { useWorkbenchPanesHost } from '#host/workbench-host.jsx';
import type { GraphicsRef, WorkbenchUnit } from '#host/workbench-host.jsx';
import { PaneButton } from '#components/pane-button.jsx';
import { PaneSurface } from '#components/pane-surface.jsx';
import { Paneview } from '#paneview/paneview.jsx';
import { PaneHeaderFill, PaneHeaderTitle, useIsPaneHeaderHosted } from '#paneview/pane-header-slots.jsx';
import {
  PaneviewHeader,
  PaneviewHeaderAction,
  PaneviewHeaderActionGroup,
  PaneviewHeaderContentActions,
  PaneviewHeaderControls,
  paneviewAttachedBodyClassName,
  paneviewAttachedSurfaceStyleOverrides,
  paneviewHeaderSize,
} from '#paneview/paneview-header.jsx';
import { createParameterDraftStore } from '#parameters/parameter-drafts.js';
import { ParameterGroupSelector } from '#parameters/parameter-group-selector.jsx';
import type {
  ParametersDrafts,
  ParametersPaneviewPersistence,
  ParametersSource,
} from '#parameters/parameters-source.js';

type ParameterGroupState = FileParameterEntry['groups'][string] | undefined;

/** What every section of one pane shares: the source, where drafts live, and how failures are shown. */
type ParametersPaneContextValue = Readonly<{
  source: ParametersSource;
  drafts: ParametersDrafts;
  run: (operation: () => Promise<void> | void) => void;
}>;

const ParametersPaneContext = createContext<ParametersPaneContextValue | undefined>(undefined);

const useParametersPane = (): ParametersPaneContextValue => {
  const value = useContext(ParametersPaneContext);
  if (value === undefined) {
    throw new Error('A parameters section rendered outside ParametersPane.');
  }
  return value;
};

/** The empty current record shown for an entry that has none yet. */
const defaultEntry: FileParameterEntry = fileParameterEntrySchema.parse({
  activeGroup: 'default',
  groups: { default: { values: {} } },
});

/* The record is re-parsed per snapshot, so the group needs a value comparison to stay
 * identity-stable. ponytail: only the authored unit claims are compared, because this group reaches
 * the form solely as the unit refinement of each field's binding; values travel their own path. */
const sameGroupClaims = (left: ParameterGroupState, right: ParameterGroupState): boolean =>
  left === right ||
  (JSON.stringify(left?.units) === JSON.stringify(right?.units) &&
    JSON.stringify(left?.sourceUnits) === JSON.stringify(right?.sourceUnits));

/**
 * Hold a group until its unit claims change.
 *
 * @param group - The group in the current record.
 * @returns The group as last held, or `group` once its claims differ.
 */
const useStableGroup = (group: ParameterGroupState): ParameterGroupState => {
  const [held, setHeld] = useState(group);
  if (!sameGroupClaims(held, group)) {
    setHeld(group);
    return group;
  }
  return held;
};

const errorMessage = (error: unknown, fallback: string): string =>
  error instanceof Error || error instanceof DOMException ? error.message : fallback;

const operationError = (outcome: Exclude<ParameterSetOutcome, { status: 'committed' }>): Error =>
  Object.assign(new Error('message' in outcome ? outcome.message : 'Parameter operation did not commit.'), {
    code: 'code' in outcome ? outcome.code : outcome.status,
  });

const noScrub: Pick<ParameterCommit, 'scrub' | 'endScrub'> = {};
const useNoScrub = (): Pick<ParameterCommit, 'scrub' | 'endScrub'> => noScrub;
const useEveryEntry = (): readonly string[] | undefined => undefined;
const noPersistence: ParametersPaneviewPersistence = {
  savedState: {},
  connectApi: () => undefined,
};
const useNoPersistence = (): ParametersPaneviewPersistence => noPersistence;

/**
 * Read the entries the pane lists.
 *
 * @returns The host's units the source has parameters for (main first), the main entry, and its graphics, whose display
 * units every section shares.
 */
const useParameterUnits = (): Readonly<{
  units: readonly WorkbenchUnit[];
  mainEntryPath: string | undefined;
  mainGraphics: GraphicsRef | undefined;
}> => {
  const host = useWorkbenchPanesHost();
  const { source } = useParametersPane();
  const units = host.useUnits();
  const useEntryPaths = source.useEntryPaths ?? useEveryEntry;
  const entryPaths = useEntryPaths();
  return useMemo(
    () => ({
      units: entryPaths === undefined ? units : units.filter(({ entryPath }) => entryPaths.includes(entryPath)),
      mainEntryPath: units[0]?.entryPath,
      mainGraphics: units[0]?.graphicsRef,
    }),
    [entryPaths, units],
  );
};

/** The single invalid-record policy refuses every unreadable record with this one code. */
const unreadableRecordCode = 'INVALID_RECORD';

/**
 * A typed load failure with the one recovery that fits it: reset an unreadable record, or retry.
 *
 * @param props - The entry, its manifest and the failure.
 * @returns The alert.
 */
function ParameterAuthorityFailure({
  entryPath,
  manifest,
  failure,
}: {
  readonly entryPath: string;
  readonly manifest: ParameterManifest | undefined;
  readonly failure: Readonly<{ code: string; message: string }>;
}): React.JSX.Element {
  const { source, run } = useParametersPane();
  const unreadable = failure.code === unreadableRecordCode;
  const { resetRecord, retry } = source;
  const canReset = unreadable && resetRecord !== undefined;
  let action: ReactNode = null;
  if (canReset) {
    action = (
      <Button
        size='sm'
        variant='outline'
        onClick={() => {
          run(async () => {
            try {
              await resetRecord(entryPath);
            } catch (error) {
              throw new Error(errorMessage(error, 'Parameters could not be reset.'), { cause: error });
            }
          });
        }}
      >
        Reset to model defaults
      </Button>
    );
  } else if (retry !== undefined) {
    action = (
      <Button
        size='sm'
        variant='outline'
        onClick={() => {
          retry(entryPath, manifest);
        }}
      >
        Retry
      </Button>
    );
  }
  return (
    <div role='alert' className='flex flex-col items-start gap-2 p-3 text-sm'>
      <p className='text-feature'>
        {unreadable ? 'Saved parameter values for this model cannot be read.' : 'Parameters could not be loaded.'}
      </p>
      <p className='text-muted-foreground'>{failure.message}</p>
      {action}
    </div>
  );
}

// ---------------------------------------------------------------------------
// One entry's parameters (a section body)
// ---------------------------------------------------------------------------

function EntryParameters({
  entryPath,
  filterTerm,
  isAllExpanded,
}: {
  readonly entryPath: string;
  readonly filterTerm: string;
  readonly isAllExpanded: boolean;
}): React.JSX.Element {
  const { source, drafts, run } = useParametersPane();
  const { mainGraphics } = useParameterUnits();
  const { manifest: parameterManifest, entry, failure } = source.useEntry(entryPath);
  const useScrub = source.useScrub ?? useNoScrub;
  const scrub = useScrub(entryPath);
  const defaultParameters = parameterManifest?.defaults ?? {};
  const jsonSchema =
    parameterManifest?.legacyProjection.status === 'usable' ? parameterManifest.legacyProjection.schema : undefined;
  const activeGroup = entry?.activeGroup;
  const parameters = useMemo(() => getActiveGroupValues(entry), [entry]);
  const parameterGroup = useStableGroup(entry === undefined ? undefined : entry.groups[entry.activeGroup]);
  const { commitValue, target } = source;
  const parameterCommit = useMemo((): ParameterCommit | undefined => {
    if (parameterManifest === undefined || activeGroup === undefined) {
      return undefined;
    }
    const commit = async (field: Parameters<ParameterCommit['commit']>[0]): Promise<ParameterSetOutcome> =>
      commitValue(entryPath, parameterManifest, { group: activeGroup, ...field });
    return {
      target: target?.(entryPath) ?? { authority: 'workbench-panes', root: '', entry: entryPath },
      group: activeGroup,
      draft: (pointer: string) => drafts.draft({ entryPath, group: activeGroup, pointer }),
      setDraft: (pointer, draft) => {
        drafts.setDraft({ entryPath, group: activeGroup, pointer }, draft);
      },
      subscribeDrafts: drafts.subscribe,
      commit,
      setValue: async (field) => {
        const outcome = await commit(field);
        // A newer edit of the same field displaced this one before it was written; it carries the base.
        if (outcome.status !== 'committed' && outcome.status !== 'cancelled-before-apply') {
          throw operationError(outcome);
        }
      },
      ...scrub,
    };
  }, [activeGroup, commitValue, drafts, entryPath, parameterManifest, scrub, target]);
  const displaySymbol = useSelector(mainGraphics, (state) => state?.context.displayUnits.length.symbol) ?? 'mm';
  // `units` and `parameterEdit` feed the RJSF form context; rebuilding either per render would
  // re-render every field template on an edit that changed one row.
  const units = useMemo(() => ({ length: { displaySymbol } }) as const, [displaySymbol]);
  const parameterEdit = useMemo<ParameterEdit | undefined>(
    () => (parameterCommit === undefined ? undefined : { kind: 'authoritative', commit: parameterCommit }),
    [parameterCommit],
  );

  const { editValues } = source;
  const handleParametersChange = useCallback(
    (values: Record<string, unknown>, base: Record<string, unknown>) => {
      if (parameterManifest !== undefined) {
        run(async () => editValues(entryPath, parameterManifest, { values, base }));
      }
    },
    [editValues, run, entryPath, parameterManifest],
  );

  if (failure !== undefined) {
    return (
      <div className={cn(paneviewAttachedBodyClassName, 'max-h-full overflow-y-auto')}>
        <ParameterAuthorityFailure entryPath={entryPath} manifest={parameterManifest} failure={failure} />
      </div>
    );
  }
  if (parameterManifest === undefined || parameterEdit === undefined) {
    /* The entry's rows are still on their way: the body keeps its box and draws the host's shape for them, with no
       sentence (Tau's Progressive Loading Policy rule 15). A host without one draws the box alone, busy. */
    const { ManifestWait } = source;
    return (
      <div
        role='group'
        aria-label={`${entryPath} parameters`}
        aria-busy='true'
        className={cn(paneviewAttachedBodyClassName, 'min-h-24')}
      >
        {ManifestWait === undefined ? null : <ManifestWait entryPath={entryPath} />}
      </div>
    );
  }

  return (
    <Parameters
      parameters={parameters}
      defaultParameters={defaultParameters}
      jsonSchema={jsonSchema}
      parameterManifest={parameterManifest}
      parameterGroup={parameterGroup}
      parameterEdit={parameterEdit}
      units={units}
      className={cn(
        paneviewAttachedBodyClassName,
        '[&_[data-slot=parameter-catalog]]:m-0 [&_[data-slot=parameter-catalog]]:rounded-none [&_[data-slot=parameter-catalog]]:border-0 [&_[data-slot=parameter-catalog]]:bg-transparent [&_[data-slot=parameter-catalog]]:p-2',
        /* OP15: at phone width the groups are cards on the pane's ground, so the entry's own card steps aside. */
        'max-md:rounded-none max-md:border-0 max-md:bg-transparent max-md:[&_[data-slot=parameter-catalog]]:px-0',
      )}
      enableSearch={false}
      filterTerm={filterTerm}
      isAllExpanded={isAllExpanded}
      onParametersChange={handleParametersChange}
    />
  );
}

// ---------------------------------------------------------------------------
// Paneview panel body
// ---------------------------------------------------------------------------

type ParametersPanelParams = {
  entryPath: string;
  filterTerm: string;
  isAllExpanded: boolean;
};

function ParametersEntryPanel({ params }: { readonly params: ParametersPanelParams }): React.JSX.Element {
  return (
    <EntryParameters entryPath={params.entryPath} filterTerm={params.filterTerm} isAllExpanded={params.isAllExpanded} />
  );
}

// ---------------------------------------------------------------------------
// Paneview panel header: file name, modified mark, group selector and entry actions
// ---------------------------------------------------------------------------

type EntryMenuItems = Readonly<{
  onOpenInViewer: (() => void) | undefined;
  onOpenInEditor: (() => void) | undefined;
  onClose: (() => void) | undefined;
  isCloseDisabled: boolean;
}>;

/**
 * List the entry menu's groups in order.
 *
 * @param items - The actions the source offers.
 * @returns The groups to draw; a group the source cannot fill is left out with its separator.
 */
const entryMenuGroups = (items: EntryMenuItems): ReadonlyArray<'open' | 'close'> => [
  ...(items.onOpenInViewer === undefined && items.onOpenInEditor === undefined ? [] : (['open'] as const)),
  ...(items.onClose === undefined ? [] : (['close'] as const)),
];

/**
 * The entry menu's rows and separators as the menu's own parts, called as a function: a phone's drawer then sees each
 * separator and parts its cards there, where a component's would sit inside one card.
 *
 * @param items - The actions the source offers.
 * @returns The menu's parts.
 */
function entryDropdownMenuItems(items: EntryMenuItems): ReactNode {
  return entryMenuGroups(items).map((group, index) => (
    <Fragment key={group}>
      {index > 0 ? <DropdownMenuSeparator /> : null}
      {group === 'open' ? (
        <>
          {items.onOpenInViewer === undefined ? null : (
            <DropdownMenuItem onSelect={items.onOpenInViewer}>
              <Box />
              <span>Open in viewer</span>
            </DropdownMenuItem>
          )}
          {items.onOpenInEditor === undefined ? null : (
            <DropdownMenuItem onSelect={items.onOpenInEditor}>
              <FileCode />
              <span>Open in editor</span>
            </DropdownMenuItem>
          )}
        </>
      ) : null}
      {group === 'close' ? (
        <DropdownMenuItem variant='destructive' disabled={items.isCloseDisabled} onSelect={items.onClose}>
          <CloseIcon />
          <span>Close renderer</span>
        </DropdownMenuItem>
      ) : null}
    </Fragment>
  ));
}

function EntryContextMenuItems({ items }: { readonly items: EntryMenuItems }): ReactNode {
  return entryMenuGroups(items).map((group, index) => (
    <Fragment key={group}>
      {index > 0 ? <ContextMenuSeparator /> : null}
      {group === 'open' ? (
        <>
          {items.onOpenInViewer === undefined ? null : (
            <ContextMenuItem onSelect={items.onOpenInViewer}>
              <Box />
              <span>Open in viewer</span>
            </ContextMenuItem>
          )}
          {items.onOpenInEditor === undefined ? null : (
            <ContextMenuItem onSelect={items.onOpenInEditor}>
              <FileCode />
              <span>Open in editor</span>
            </ContextMenuItem>
          )}
        </>
      ) : null}
      {group === 'close' ? (
        <ContextMenuItem variant='destructive' disabled={items.isCloseDisabled} onSelect={items.onClose}>
          <CloseIcon />
          <span>Close renderer</span>
        </ContextMenuItem>
      ) : null}
    </Fragment>
  ));
}

/**
 * What an entry's header offers, wherever it is drawn: its modified state and reset, the expand/collapse toggle, the
 * group selector's inputs and the entry menu.
 *
 * @param entryPath - The entry.
 * @returns The header's state and actions.
 */
const useEntryHeader = (entryPath: string) => {
  const { source, run } = useParametersPane();
  const { units } = useParameterUnits();
  const { manifest: parameterManifest, entry } = source.useEntry(entryPath);
  const displayEntry = entry ?? defaultEntry;

  const showCollapseToggle = Boolean(
    parameterManifest?.legacyProjection.status === 'usable' &&
    hasJsonSchemaObjectProperties(parameterManifest.legacyProjection.schema),
  );

  const hasModifiedParameters = useMemo(() => {
    return Object.keys(getActiveGroupValues(entry)).length > 0;
  }, [entry]);

  const isLastEntry = units.length <= 1;

  const { replaceValues, openInViewer, openInEditor, closeEntry, groups } = source;
  const handleReset = useCallback(() => {
    if (parameterManifest !== undefined) {
      run(async () => replaceValues(entryPath, parameterManifest, {}));
    }
  }, [replaceValues, run, entryPath, parameterManifest]);

  const items = useMemo(
    (): EntryMenuItems => ({
      onOpenInViewer:
        openInViewer === undefined
          ? undefined
          : () => {
              openInViewer(entryPath);
            },
      onOpenInEditor:
        openInEditor === undefined
          ? undefined
          : () => {
              openInEditor(entryPath);
            },
      onClose:
        closeEntry === undefined
          ? undefined
          : () => {
              if (!isLastEntry) {
                closeEntry(entryPath);
              }
            },
      isCloseDisabled: isLastEntry,
    }),
    [closeEntry, entryPath, isLastEntry, openInEditor, openInViewer],
  );
  const hasMenu = entryMenuGroups(items).length > 0;

  return {
    parameterManifest,
    displayEntry,
    groups,
    run,
    showCollapseToggle,
    hasModifiedParameters,
    handleReset,
    items,
    hasMenu,
  } as const;
};

function ParametersPanelHeader({
  api,
  params,
}: {
  readonly api: PaneviewPanelApi;
  readonly params: ParametersPanelParams;
}): React.JSX.Element {
  const { entryPath } = params;
  const {
    parameterManifest,
    displayEntry,
    groups,
    run,
    showCollapseToggle,
    hasModifiedParameters,
    handleReset,
    items,
    hasMenu,
  } = useEntryHeader(entryPath);

  const handleToggleAllExpanded = useCallback(() => {
    api.updateParameters({ isAllExpanded: !params.isAllExpanded });
  }, [api, params.isAllExpanded]);

  const header = (
    <PaneSurface surface='content'>
      <PaneviewHeader api={api} title={entryPath}>
        {hasModifiedParameters ? (
          /* Status sits beside the file name, as a parameter's mark sits beside its label. */
          <PaneviewHeaderControls className='ml-0'>
            <ModifiedIndicator
              tooltip='Reset parameters'
              className='size-6 group-hover/paneview-header:**:data-[slot=dot]:opacity-0 group-hover/paneview-header:**:data-[slot=icon]:opacity-100'
              onReset={handleReset}
            />
          </PaneviewHeaderControls>
        ) : null}
        <PaneviewHeaderControls data-testid='paneview-header-controls'>
          <PaneviewHeaderActionGroup
            data-testid='paneview-header-actions'
            className='opacity-0 transition-opacity duration-150 group-focus-within/paneview-header:opacity-100 group-hover/paneview-header:opacity-100 motion-reduce:transition-none pointer-coarse:opacity-100 [&:has([data-state=open])]:opacity-100 [@media(hover:none)]:opacity-100'
          >
            {/* Choosing a group is an action, not status: it is revealed with the others. */}
            {groups === undefined ? null : (
              <ParameterGroupSelector
                filePath={entryPath}
                manifest={parameterManifest}
                groups={displayEntry.groups}
                activeGroup={displayEntry.activeGroup}
                operations={groups}
                run={run}
              />
            )}
            <PaneviewHeaderContentActions>
              {showCollapseToggle ? (
                <PaneviewHeaderAction
                  aria-expanded={params.isAllExpanded}
                  aria-label={params.isAllExpanded ? 'Collapse all' : 'Expand all'}
                  tooltip={params.isAllExpanded ? 'Collapse all' : 'Expand all'}
                  onClick={handleToggleAllExpanded}
                >
                  {params.isAllExpanded ? <CopyMinus /> : <CopyPlus />}
                </PaneviewHeaderAction>
              ) : null}
            </PaneviewHeaderContentActions>
            {hasMenu ? (
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <PaneviewHeaderAction aria-label='Compilation unit actions' tooltip='More actions'>
                    <MoreIcon />
                  </PaneviewHeaderAction>
                </DropdownMenuTrigger>
                <DropdownMenuContent align='end' side='bottom'>
                  {entryDropdownMenuItems(items)}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </PaneviewHeaderActionGroup>
        </PaneviewHeaderControls>
      </PaneviewHeader>
    </PaneSurface>
  );

  if (!hasMenu) {
    return header;
  }
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div className='contents'>{header}</div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <EntryContextMenuItems items={items} />
      </ContextMenuContent>
    </ContextMenu>
  );
}

const paneviewComponents = { parametersPanel: ParametersEntryPanel };
const paneviewHeaderComponents = { parametersHeader: ParametersPanelHeader };

// ---------------------------------------------------------------------------
// One entry under a hosted header (a phone drawer's): Rule 6, one header
// ---------------------------------------------------------------------------

/**
 * The entry's actions in the host header's end slot: one ⋯ holding Reset, always listed and disabled while the active
 * group holds no values (OP17), then the rest (expand or collapse all, the group, the entry menu).
 *
 * @param props - The entry, whether its groups are expanded and how to toggle that.
 * @returns The ⋯ menu and the group selector it opens.
 */
function HostedEntryActions({
  entryPath,
  isAllExpanded,
  onToggleAllExpanded,
}: {
  readonly entryPath: string;
  readonly isAllExpanded: boolean;
  readonly onToggleAllExpanded: () => void;
}): React.JSX.Element {
  const {
    parameterManifest,
    displayEntry,
    groups,
    run,
    showCollapseToggle,
    hasModifiedParameters,
    handleReset,
    items,
    hasMenu,
  } = useEntryHeader(entryPath);
  const [isGroupSelectorOpen, setIsGroupSelectorOpen] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      {/* One ⋯ in the header's end, as every pane's (Rule 6a): the drawer bar keeps ⋯ and the filter toggle, so the
          title stays on its centre line. Reset leads the menu. */}
      <DropdownMenu modal={false}>
        {/* Portalled into the header, it keeps the pane's context: the header's chrome size is named here. */}
        <ControlSurface surface='chrome' controlSize='chrome'>
          <DropdownMenuTrigger asChild>
            <PaneButton ref={moreRef} aria-label='More parameter actions' data-slot='parameters-header-actions'>
              <MoreIcon aria-hidden />
            </PaneButton>
          </DropdownMenuTrigger>
        </ControlSurface>
        <DropdownMenuContent align='end' side='bottom' drawerTitle='Parameters'>
          {/* Always listed, and disabled while the active group holds no values (OP17). */}
          <DropdownMenuItem disabled={!hasModifiedParameters} onSelect={handleReset}>
            <RotateCcw />
            <span>Reset parameters</span>
          </DropdownMenuItem>
          {showCollapseToggle ? (
            <DropdownMenuItem onSelect={onToggleAllExpanded}>
              {isAllExpanded ? <CopyMinus /> : <CopyPlus />}
              <span>{isAllExpanded ? 'Collapse all' : 'Expand all'}</span>
            </DropdownMenuItem>
          ) : null}
          {groups === undefined ? null : (
            <DropdownMenuItem
              onSelect={() => {
                setIsGroupSelectorOpen(true);
              }}
            >
              <Layers />
              <span className='min-w-0 truncate'>Group: {displayEntry.activeGroup}</span>
            </DropdownMenuItem>
          )}
          {hasMenu ? <DropdownMenuSeparator /> : null}
          {entryDropdownMenuItems(items)}
        </DropdownMenuContent>
      </DropdownMenu>
      {groups === undefined ? null : (
        <ParameterGroupSelector
          filePath={entryPath}
          manifest={parameterManifest}
          groups={displayEntry.groups}
          activeGroup={displayEntry.activeGroup}
          operations={groups}
          run={run}
          isOpen={isGroupSelectorOpen}
          onOpenChange={setIsGroupSelectorOpen}
        >
          {/* Opened from ⋯, so the list has no trigger of its own to show; focus returns to ⋯. */}
          <span
            aria-hidden
            tabIndex={-1}
            className='sr-only'
            onFocus={() => {
              moreRef.current?.focus();
            }}
          />
        </ParameterGroupSelector>
      )}
    </>
  );
}

/**
 * The units a hosted pane can show, by entry, in the host header's title capsule.
 *
 * @param props - The units, the shown entry and how to choose another.
 * @returns The picker.
 */
function HostedUnitPicker({
  units,
  entryPath,
  onSelect,
}: {
  readonly units: readonly WorkbenchUnit[];
  readonly entryPath: string;
  readonly onSelect: (entryPath: string) => void;
}): React.JSX.Element {
  const groupedItems = useMemo(() => [{ name: 'Compilation units', items: [...units] }], [units]);
  const selected = useMemo(() => units.find((unit) => unit.entryPath === entryPath), [entryPath, units]);
  return (
    <ComboBoxResponsive
      groupedItems={groupedItems}
      renderLabel={(unit) => <span className='min-w-0 truncate'>{unit.entryPath}</span>}
      getValue={(unit) => unit.entryPath}
      value={selected}
      title='Compilation units'
      description='Choose the unit whose parameters to show.'
      onSelect={onSelect}
    >
      <PaneHeaderTitle title={entryPath} aria-label={`Compilation unit: ${entryPath}`} />
    </ComboBoxResponsive>
  );
}

/**
 * The pane under a hosted header: one entry's parameters, with its actions in the header's end slot and, when the pane
 * has several units, a unit picker as the header's title. No paneview header of its own.
 *
 * @param props - The units, the main entry and the filter.
 * @returns The hosted pane body.
 */
function HostedParameters({
  units,
  mainEntryPath,
  filterTerm,
}: {
  readonly units: readonly WorkbenchUnit[];
  readonly mainEntryPath: string | undefined;
  readonly filterTerm: string;
}): React.JSX.Element {
  const [chosenEntryPath, setChosenEntryPath] = useState(mainEntryPath);
  const [isAllExpanded, setIsAllExpanded] = useState(true);
  const entryPath = units.find((unit) => unit.entryPath === chosenEntryPath)?.entryPath ?? units[0]!.entryPath;
  return (
    <>
      {units.length > 1 ? (
        <PaneHeaderFill name='title'>
          <HostedUnitPicker units={units} entryPath={entryPath} onSelect={setChosenEntryPath} />
        </PaneHeaderFill>
      ) : null}
      <PaneHeaderFill name='end'>
        <HostedEntryActions
          entryPath={entryPath}
          isAllExpanded={isAllExpanded}
          onToggleAllExpanded={() => {
            setIsAllExpanded((current) => !current);
          }}
        />
      </PaneHeaderFill>
      <div data-slot='parameters-hosted-entry' className='flex size-full min-h-0 flex-col overflow-y-auto px-2 pb-2'>
        <EntryParameters key={entryPath} entryPath={entryPath} filterTerm={filterTerm} isAllExpanded={isAllExpanded} />
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// One Paneview section per entry
// ---------------------------------------------------------------------------

function ParametersPaneview({
  units,
  mainEntryPath,
  filterTerm,
}: {
  readonly units: readonly WorkbenchUnit[];
  readonly mainEntryPath: string | undefined;
  readonly filterTerm: string;
}): React.JSX.Element {
  const { source } = useParametersPane();
  const usePersistence = source.usePaneviewPersistence ?? useNoPersistence;
  const { savedState, connectApi } = usePersistence();
  const paneviewApiRef = useRef<PaneviewApi | undefined>(undefined);

  const paneviewKey = useMemo(() => units.map(({ entryPath }) => entryPath).join('\0'), [units]);

  const handleReady = useCallback(
    (event: { api: PaneviewApi }) => {
      paneviewApiRef.current = event.api;
      connectApi(event.api);

      for (const { entryPath } of units) {
        const isMain = entryPath === mainEntryPath;
        const initial = savedState[entryPath] ?? { isExpanded: isMain, size: isMain ? 200 : undefined };

        event.api.addPanel({
          id: entryPath,
          title: entryPath,
          component: 'parametersPanel',
          headerComponent: 'parametersHeader',
          headerSize: paneviewHeaderSize,
          isExpanded: initial.isExpanded,
          minimumBodySize: 80,
          size: initial.size,
          params: {
            entryPath,
            filterTerm,
            isAllExpanded: true,
          } satisfies ParametersPanelParams,
        });
      }
    },
    [units, mainEntryPath, filterTerm, savedState, connectApi],
  );

  useEffect(() => {
    const api = paneviewApiRef.current;
    if (!api) {
      return;
    }
    for (const panel of api.panels) {
      panel.api.updateParameters({ filterTerm });
    }
  }, [filterTerm]);

  return (
    <Paneview
      key={paneviewKey}
      className={paneviewAttachedSurfaceStyleOverrides}
      components={paneviewComponents}
      headerComponents={paneviewHeaderComponents}
      onReady={handleReady}
    />
  );
}

function ParametersContent({ filterTerm }: { readonly filterTerm: string }): React.JSX.Element {
  const { units, mainEntryPath } = useParameterUnits();
  const isHosted = useIsPaneHeaderHosted();

  if (units.length === 0) {
    /* Explains why the pane is empty and what to do about it (PN-PAR-4). */
    return (
      <PanelEmptyState
        icon={SlidersHorizontal}
        title='No parameters yet'
        description='Parameters appear when an open model file exports them. Ask the agent to expose a value as a parameter.'
      />
    );
  }

  if (isHosted) {
    return <HostedParameters units={units} mainEntryPath={mainEntryPath} filterTerm={filterTerm} />;
  }

  return <ParametersPaneview units={units} mainEntryPath={mainEntryPath} filterTerm={filterTerm} />;
}

/**
 * The Parameters pane body, drawn from the host's units and its {@link ParametersSource}: a filter over every entry and
 * one section per entry with its file name, modified mark, group selector, expand/collapse all and entry menu. Under a
 * host header (`PaneHeaderSlots` with its `PaneHeaderSlot`s rendered, as a phone drawer does) it shows one entry and
 * hands its header over: ⋯ (Reset first) to the `end` slot, and with several units a unit picker to the `title` slot.
 *
 * @returns The pane, or nothing when the host offers no parameters source.
 * @public
 */
export function ParametersPane(): React.JSX.Element | undefined {
  const { parameters: source } = useWorkbenchPanesHost();
  const [filterTerm, setFilterTerm] = useState('');
  const [operationError, setOperationError] = useState<string | undefined>(undefined);
  const [localDrafts] = useState(createParameterDraftStore);
  const reportError = source?.reportError ?? setOperationError;
  const run = useCallback(
    (operation: () => Promise<void> | void): void => {
      const settle = async (): Promise<void> => {
        try {
          await operation();
        } catch (error) {
          reportError(errorMessage(error, 'Parameter operation failed.'));
        }
      };
      if (source?.reportError === undefined) {
        setOperationError(undefined);
      }
      // async-iife: bootstrap -- UI event callbacks cannot return the operation promise.
      void settle();
    },
    [reportError, source?.reportError],
  );
  const context = useMemo(
    () => (source === undefined ? undefined : { source, drafts: source.drafts ?? localDrafts, run }),
    [localDrafts, run, source],
  );

  if (context === undefined) {
    return undefined;
  }

  return (
    <PaneSurface>
      <ParametersPaneContext.Provider value={context}>
        <div
          data-slot='parameters-panel-body'
          /* At phone width the pane paints its host drawer's one surface (`--drawer-surface`), the colour of the
             drawer's header and grabber row, so header and content never differ; the sidebar's outside a drawer. */
          className='flex size-full min-h-0 flex-col overflow-hidden bg-sidebar max-md:bg-(--drawer-surface,var(--sidebar-background))'
        >
          <PaneSearchRegion
            data-slot='parameters-filter'
            className='shrink-0 bg-sidebar px-2 pt-2 max-md:bg-transparent max-md:px-4'
          >
            <SearchInput
              aria-label='Filter parameters'
              placeholder='Filter parameters…'
              value={filterTerm}
              /* A coarse pointer's tap host: 4px above and below the field (32px from `md` up), over the gap under it (Rule 1). */
              containerClassName='touch-reach-y-1 pointer-coarse:z-1'
              className='h-7 min-w-0 bg-background md:pointer-coarse:h-8'
              onChange={(event) => {
                setFilterTerm(event.target.value);
              }}
              onClear={() => {
                setFilterTerm('');
              }}
            />
          </PaneSearchRegion>
          {operationError === undefined ? null : (
            <p role='alert' className='shrink-0 px-3 pt-2 text-xs text-destructive'>
              {operationError}
            </p>
          )}
          <div className='min-h-0 flex-1 overflow-hidden'>
            <ParametersContent filterTerm={filterTerm} />
          </div>
        </div>
      </ParametersPaneContext.Provider>
    </PaneSurface>
  );
}
