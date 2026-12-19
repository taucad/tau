import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Box, Eye } from 'lucide-react';
import { useSelector } from '@xstate/react';
import type { ActorRefFrom } from 'xstate';
import type { PaneviewPanelApi } from 'dockview-react';
import type { GeometryComponentManifest, GeometryComponentNode } from '@taucad/types';
import { Button } from '@taucad/ui/components/button';
import { ComboBoxResponsive } from '@taucad/ui/components/combobox-responsive';
import type { ComboBoxGroup } from '@taucad/ui/components/combobox-responsive';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@taucad/ui/components/collapsible';
import { PanelEmptyState } from '@taucad/ui/components/panel-empty-state';
import { PaneVirtualList } from '@taucad/ui/components/pane-virtual-list';
import { cn } from '@taucad/ui/utils/cn';
import { PartPropertiesPanel } from '@taucad/viewer/cad/part-properties-panel';
import type { PartThumbnailState } from '@taucad/viewer/cad/part-thumbnail-state';
import { buildGeometryComponentReference } from '@taucad/viewer/graphics/metadata/geometry-component-reference';
import {
  deriveModelInteractionUnitId,
  getModelInteractionUnitState,
} from '@taucad/viewer/machines/model-interaction.machine';
import type { modelInteractionMachine } from '@taucad/viewer/machines/model-interaction.machine';
import type { GraphicsRef } from '#host/workbench-host.jsx';
import { useWorkbenchPanesHost } from '#host/workbench-host.jsx';
import type { ModelComponentTarget, ModelThumbnailRequest, ModelThumbnails } from '#model/model-source.js';
import { ComponentRow } from '#model/component-row.jsx';
import { ModelNetsSection } from '#model/model-nets.jsx';
import { inspectedElectricalDocument } from '@taucad/viewer/graphics/metadata/electrical-inspect';
import type { BoardNetId as ElectricalNetId } from '@taucad/viewer/graphics/metadata/electrical-inspect';
import { ModelComponentPropertiesPageContext } from '#component-menu/component-action-menu.jsx';
import { getVisibleModelComponents, isPreviewablePart } from '#model/visible-components.js';
import {
  PaneviewHeader,
  PaneviewHeaderAction,
  PaneviewHeaderControls,
  paneviewAttachedBodyClassName,
} from '#paneview/paneview-header.jsx';
import { textLinkVariants } from '@taucad/ui/components/text-link.variants';
import { PaneSurface } from '#components/pane-surface.jsx';
import { PaneButton } from '#components/pane-button.jsx';
import { ControlSurface } from '@taucad/ui/components/control-surface';

/* Rows this far beyond either edge of the pane mount and request their previews, so a row is usually ready
   before it scrolls into view: about six 80 px rows. */
const previewLookahead = 480;

type ModelInteractionRef = ActorRefFrom<typeof modelInteractionMachine>;

/**
 * A reveal request the pane is acting on; `requestId` makes a repeat of the same component a new request.
 *
 * @internal
 */
export type ModelComponentRevealTarget = ModelComponentTarget & { readonly requestId: number };

/**
 * What each entry section receives through Paneview.
 *
 * @internal
 */
export type ModelPaneviewPanelParams = {
  entryPath: string;
  graphicsRef?: GraphicsRef;
  query: string;
  revealTarget?: ModelComponentRevealTarget;
  onReveal?: (target: ModelComponentTarget) => void;
  /**
   * Under a hosted header (a phone drawer): the unit fills the drawer, with no section card, its parts' properties are a
   * page of each part's ⋯ menu, and its Missing parts a pushed list of rows.
   */
  isHosted?: boolean;
  onSelectionChange?: (unitId: string, node: GeometryComponentNode | undefined, entryPath: string) => void;
  /** Whether the unit's board holds a selected pad, trace, via or pour or a highlighted net, for the Properties card. */
  onBoardSelectionChange?: (selection: {
    readonly unitId: string;
    readonly entryPath: string;
    readonly isSelected: boolean;
  }) => void;
  onPreviewChange?: (change: {
    readonly unitId: string;
    readonly componentId: string;
    readonly preview: PartThumbnailState | undefined;
    readonly retry: () => void;
    readonly decodeError: () => void;
    readonly decoded: () => void;
  }) => void;
};

/**
 * What the Properties section receives through Paneview.
 *
 * @internal
 */
export type ModelPropertiesPanelParams = {
  /** The selected part, with the unit it is of, so the board's section takes its preview only for the same part. */
  selected?: { readonly node: GeometryComponentNode; readonly entryPath: string; readonly unitId?: string };
  /** The unit whose board the section describes, when its manifest carries an electrical document. */
  board?: { readonly graphicsRef: GraphicsRef; readonly unitId: string; readonly entryPath: string };
  preview?: PartThumbnailState;
  onOpenPreview?: (origin: HTMLElement) => void;
  onRetryPreview?: () => void;
  onPreviewDecodeError?: () => void;
  onPreviewDecoded?: () => void;
};

const emptyPreviews: ReadonlyMap<string, PartThumbnailState> = new Map();
const noThumbnails: ModelThumbnails = {
  previews: emptyPreviews,
  retry() {
    /* No thumbnail renderer. */
  },
  failDecode() {
    /* No thumbnail renderer. */
  },
  markDecoded() {
    /* No thumbnail renderer. */
  },
};
const useNoThumbnails = (_request: ModelThumbnailRequest): ModelThumbnails => noThumbnails;

/**
 * The model-interaction unit a section shows.
 *
 * @param entryPath - The section's entry.
 * @param graphicsRef - The graphics actor showing it.
 * @returns The presented unit when the host follows it, else the entry path's unit.
 */
function useModelUnitId(entryPath: string, graphicsRef: GraphicsRef): string {
  const followsPresented = useWorkbenchPanesHost().model?.unitIdentity === 'presented';
  const presented = useSelector(graphicsRef, (state) =>
    followsPresented ? state.context.modelInteractionUnitId : undefined,
  );
  return presented ?? deriveModelInteractionUnitId({ sourceFile: entryPath });
}

/**
 * One entry's section body: its component tree, or why there is none.
 *
 * @internal
 * @returns The section body.
 */
export function ModelPaneviewPanel({ params }: { readonly params: ModelPaneviewPanelParams }): React.JSX.Element {
  if (!params.graphicsRef) {
    return <ModelPaneviewPanelSurface entryPath={params.entryPath} isHosted={params.isHosted} />;
  }

  return <LiveModelPaneviewPanel params={params} graphicsRef={params.graphicsRef} />;
}

function LiveModelPaneviewPanel({
  params,
  graphicsRef,
}: {
  readonly params: ModelPaneviewPanelParams;
  readonly graphicsRef: GraphicsRef;
}): React.JSX.Element {
  const modelRef = useSelector(
    graphicsRef,
    (state) => state.context.modelInteractionRef as ModelInteractionRef | undefined,
  );

  if (!modelRef) {
    return <ModelPaneviewPanelSurface entryPath={params.entryPath} isHosted={params.isHosted} />;
  }

  return <LiveComponentTree params={params} graphicsRef={graphicsRef} modelRef={modelRef} />;
}

function LiveComponentTree({
  params,
  graphicsRef,
  modelRef,
}: {
  readonly params: ModelPaneviewPanelParams;
  readonly graphicsRef: GraphicsRef;
  readonly modelRef: ModelInteractionRef;
}): React.JSX.Element {
  const source = useWorkbenchPanesHost().model;
  const [scroller, setScroller] = useState<HTMLDivElement>();
  // oxlint-disable-next-line typescript/no-restricted-types -- React passes null when a callback ref detaches.
  const attachScroller = useCallback((element: HTMLDivElement | null) => {
    setScroller(element ?? undefined);
  }, []);
  const unitId = useModelUnitId(params.entryPath, graphicsRef);
  const unitState = useSelector(modelRef, (state) => getModelInteractionUnitState(state.context, unitId));
  const {
    manifest,
    hoveredComponentId,
    selectedComponentIds,
    hiddenComponentIds,
    isolatedComponentIds,
    focusedComponentId,
    opacityByComponentId,
    selectedFeatureId,
    highlightedNetIds,
  } = unitState;
  const electrical = inspectedElectricalDocument(manifest);
  const root = manifest ? manifest.nodesById[manifest.rootId] : undefined;
  const childCount = root?.childIds.length ?? 0;
  const normalizedQuery = params.query.trim().toLowerCase();
  const visibleNodes = useMemo(
    () => (manifest ? getVisibleModelComponents(manifest, normalizedQuery) : []),
    [manifest, normalizedQuery],
  );
  const [visiblePreviewIds, setVisiblePreviewIds] = useState<readonly string[]>([]);
  const leafPartIds = useMemo(
    () =>
      manifest?.nodeOrder.filter((id) => {
        const node = manifest.nodesById[id];
        return node?.kind === 'part' && node.childIds.length === 0;
      }) ?? [],
    [manifest],
  );
  const currentSelection = selectedComponentIds.at(-1);
  const hasThumbnails = source?.useThumbnails !== undefined;
  const useThumbnails = source?.useThumbnails ?? useNoThumbnails;
  const thumbnails = useThumbnails({
    entryPath: params.entryPath,
    unitId,
    graphicsRef,
    manifest,
    selectedComponentIds,
    visibleComponentIds: visiblePreviewIds,
  });
  const { previews, retry: retryPreview, failDecode, markDecoded } = thumbnails;
  const selectedPreview = currentSelection ? previews.get(currentSelection) : undefined;

  useEffect(() => {
    if (!scroller || !hasThumbnails) {
      return undefined;
    }
    const visibleIds = new Set(visibleNodes.map((node) => node.id));
    const mounted = new Set<HTMLElement>();
    const inView = new Set<string>();
    let active = true;
    const publishVisible = (): void => {
      if (!active) {
        return;
      }
      // Rows on screen first, then the mounted lookahead rows above and below, which the virtual list keeps
      // mounted within `previewLookahead` of the viewport. The observer cannot see those: the list's own
      // scroller clips them before the pane's root margin applies.
      const lookahead = [...mounted].flatMap((row) => {
        const id = row.dataset['modelComponentId'];
        return id && !inView.has(id) ? [id] : [];
      });
      const next = [...new Set([...inView, ...lookahead])].slice(0, 127);
      setVisiblePreviewIds((current) =>
        current.length === next.length && current.every((id, index) => id === next[index]) ? current : next,
      );
    };
    const observer =
      typeof IntersectionObserver === 'undefined'
        ? undefined
        : new IntersectionObserver(
            (entries) => {
              if (!active) {
                return;
              }
              for (const entry of entries) {
                const row = entry.target as HTMLElement;
                const id = row.dataset['modelComponentId'];
                if (!id || !visibleIds.has(id) || !mounted.has(row)) {
                  continue;
                }
                if (entry.isIntersecting) {
                  inView.add(id);
                } else {
                  inView.delete(id);
                }
              }
              publishVisible();
            },
            { root: scroller, rootMargin: '56px 0px' },
          );
    const syncMountedRows = (): void => {
      if (!active) {
        return;
      }
      const rows = new Set(
        [...scroller.querySelectorAll<HTMLElement>('[data-model-component-row]')].filter((row) =>
          visibleIds.has(row.dataset['modelComponentId'] ?? ''),
        ),
      );
      for (const row of mounted) {
        if (!rows.has(row)) {
          observer?.unobserve(row);
          mounted.delete(row);
          const id = row.dataset['modelComponentId'];
          if (id) {
            inView.delete(id);
          }
        }
      }
      for (const row of rows) {
        if (!mounted.has(row)) {
          mounted.add(row);
          observer?.observe(row);
        }
      }
      if (!observer) {
        inView.clear();
        for (const row of [...rows].slice(0, 32)) {
          const id = row.dataset['modelComponentId'];
          if (id) {
            inView.add(id);
          }
        }
      }
      publishVisible();
    };
    // Virtual rows mount and unmount while the manifest and filter stay unchanged.
    const mountedRows = new MutationObserver(syncMountedRows);
    mountedRows.observe(scroller, { childList: true, subtree: true });
    syncMountedRows();
    return () => {
      active = false;
      mountedRows.disconnect();
      observer?.disconnect();
    };
  }, [hasThumbnails, scroller, visibleNodes]);

  useEffect(() => {
    const selectedId = selectedComponentIds.at(-1);
    params.onSelectionChange?.(unitId, selectedId ? manifest?.nodesById[selectedId] : undefined, params.entryPath);
  }, [manifest, params.entryPath, params.onSelectionChange, selectedComponentIds, unitId]);

  const isBoardSelected =
    electrical !== undefined &&
    (selectedFeatureId !== undefined || (highlightedNetIds?.length ?? 0) > 0 || selectedComponentIds.length > 0);
  // Every change of the board's selection or highlight reports again, so the latest one takes Properties back from a
  // selection made since in another unit.
  const boardSelectionKey = isBoardSelected
    ? [selectedComponentIds.join('\n'), selectedFeatureId ?? '', (highlightedNetIds ?? []).join('\n')].join('\0')
    : undefined;
  const { onBoardSelectionChange } = params;
  useEffect(() => {
    onBoardSelectionChange?.({ unitId, entryPath: params.entryPath, isSelected: boardSelectionKey !== undefined });
  }, [boardSelectionKey, onBoardSelectionChange, params.entryPath, unitId]);

  const onSelect = source?.onSelect;
  const reportedSelection = useRef<string | undefined>(undefined);
  useEffect(() => {
    const node = currentSelection ? manifest?.nodesById[currentSelection] : undefined;
    const key = node ? `${unitId}\0${node.id}` : undefined;
    if (!onSelect || key === reportedSelection.current) {
      return;
    }
    reportedSelection.current = key;
    onSelect(manifest && node ? buildGeometryComponentReference(manifest, node) : undefined);
  }, [currentSelection, manifest, onSelect, unitId]);

  useEffect(() => {
    if (currentSelection) {
      params.onPreviewChange?.({
        unitId,
        componentId: currentSelection,
        preview: selectedPreview,
        retry: () => {
          retryPreview();
        },
        decodeError: () => {
          if (selectedPreview?.bytes) {
            failDecode(currentSelection, selectedPreview.bytes);
          }
        },
        decoded: () => {
          if (selectedPreview?.bytes) {
            markDecoded(currentSelection, selectedPreview.bytes);
          }
        },
      });
    }
  }, [currentSelection, failDecode, markDecoded, params.onPreviewChange, retryPreview, selectedPreview, unitId]);

  const openPartGallery = source?.openPartGallery;
  const renderPropertiesPage = useCallback(
    (node: GeometryComponentNode): ReactNode => {
      const preview = previews.get(node.id);
      const bytes = preview?.bytes;
      return (
        <PartPropertiesPanel
          node={node}
          entryPath={params.entryPath}
          preview={preview}
          onOpenPreview={
            openPartGallery && isPreviewablePart(node)
              ? (origin) => {
                  openPartGallery({ graphicsRef, unitId, componentId: node.id, source: 'explorer', origin });
                }
              : undefined
          }
          onRetryPreview={() => {
            retryPreview(node.id);
          }}
          onPreviewDecodeError={
            bytes
              ? () => {
                  failDecode(node.id, bytes);
                }
              : undefined
          }
          onPreviewDecoded={
            bytes
              ? () => {
                  markDecoded(node.id, bytes);
                }
              : undefined
          }
        />
      );
    },
    [failDecode, graphicsRef, markDecoded, openPartGallery, params.entryPath, previews, retryPreview, unitId],
  );

  const nets =
    electrical === undefined ? undefined : (
      <ModelNetsSection
        document={electrical}
        graphicsRef={graphicsRef}
        unitId={unitId}
        highlightedNetIds={highlightedNetIds ?? []}
        query={params.query}
      />
    );

  if (!manifest || !root || childCount === 0) {
    // A board with nets and copper but no placed parts still lists its nets.
    return (
      <ModelPaneviewPanelSurface entryPath={params.entryPath} isHosted={params.isHosted} footer={nets}>
        {nets === undefined ? undefined : <ExplorerNoPartsState />}
      </ModelPaneviewPanelSurface>
    );
  }

  const missingParts = params.isHosted ? (
    <HostedMissingParts
      manifest={manifest}
      ids={leafPartIds}
      graphicsRef={graphicsRef}
      unitId={unitId}
      entryPath={params.entryPath}
      onReveal={params.onReveal}
    />
  ) : (
    <Collapsible>
      {/* Under a coarse pointer the footer pads Missing by 10 px above and below, so its 44 px target fits inside
              the footer, under its 1 px rule (Rule 1). */}
      <div className='flex min-w-0 items-center justify-between gap-2 border-t px-2 py-1 text-xs text-muted-foreground pointer-coarse:py-2.5'>
        <span className='truncate'>Weight · 0 of {leafPartIds.length} parts known</span>
        <span className='shrink-0 font-mono'>Unknown</span>
        {leafPartIds.length > 0 ? (
          <CollapsibleTrigger
            className={cn(
              /* A 24 px chip at phone width, round (Rule 3), with a 44 px target inside the footer's touch row:
                     under a coarse pointer it is at least 44 px wide, so its target needs no reach along the row. */
              'touch-target shrink-0 rounded-sm touch-reach-y-2.5 focus-visible:focus-outline pointer-coarse:min-h-6 pointer-coarse:min-w-11 max-md:shape-round',
              textLinkVariants(),
            )}
          >
            Missing
          </CollapsibleTrigger>
        ) : undefined}
      </div>
      <CollapsibleContent className='border-t p-1'>
        <MissingPartList
          manifest={manifest}
          ids={leafPartIds}
          graphicsRef={graphicsRef}
          unitId={unitId}
          entryPath={params.entryPath}
          onReveal={params.onReveal}
        />
      </CollapsibleContent>
    </Collapsible>
  );

  const footer =
    nets === undefined ? (
      missingParts
    ) : (
      <>
        {nets}
        {missingParts}
      </>
    );
  const tree = (
    <ModelPaneviewPanelSurface
      entryPath={params.entryPath}
      isHosted={params.isHosted}
      contentRef={attachScroller}
      footer={footer}
    >
      {normalizedQuery && visibleNodes.length === 0 ? (
        <ExplorerNoMatchesState />
      ) : (
        <ComponentRows
          ariaLabel={`Model components for ${params.entryPath}`}
          manifest={manifest}
          nodes={visibleNodes}
          query={params.query}
          graphicsRef={graphicsRef}
          unitId={unitId}
          hoveredComponentId={hoveredComponentId}
          selectedComponentIds={selectedComponentIds}
          hiddenComponentIds={hiddenComponentIds}
          isolatedComponentIds={isolatedComponentIds}
          focusedComponentId={focusedComponentId}
          opacityByComponentId={opacityByComponentId}
          rootDepth={root.depth}
          revealTarget={params.revealTarget?.unitId === unitId ? params.revealTarget : undefined}
          previews={previews}
          onRetryPreview={retryPreview}
          onPreviewDecodeError={failDecode}
          onPreviewDecoded={markDecoded}
        />
      )}
    </ModelPaneviewPanelSurface>
  );
  return params.isHosted ? (
    <ModelComponentPropertiesPageContext value={renderPropertiesPage}>{tree}</ModelComponentPropertiesPageContext>
  ) : (
    tree
  );
}

function ModelPaneviewPanelSurface({
  entryPath,
  isHosted = false,
  children,
  footer,
  contentRef,
}: {
  readonly isHosted?: boolean;
  /** The unit's entry, which names its region as its header names the unit. */
  readonly entryPath: string;
  readonly children?: React.ReactNode;
  readonly footer?: React.ReactNode;
  readonly contentRef?: React.Ref<HTMLDivElement>;
}): React.JSX.Element {
  return (
    <section
      aria-label={`Model unit ${entryPath}`}
      data-slot='model-unit-surface'
      className={cn('flex h-full flex-col', !isHosted && paneviewAttachedBodyClassName)}
    >
      <div
        ref={contentRef}
        data-slot='model-unit-scroller'
        className={cn('min-h-0 flex-1 overflow-hidden p-2', isHosted && 'max-md:px-4')}
      >
        {children ?? <ExplorerUnavailableState />}
      </div>
      {footer}
    </section>
  );
}

/**
 * One entry's section header: the entry path, its component count and a show-hidden action.
 *
 * @internal
 * @returns The Paneview header element.
 */
export function ModelPaneviewHeader({
  api,
  params,
}: {
  readonly api: PaneviewPanelApi;
  readonly params: ModelPaneviewPanelParams;
}): React.JSX.Element {
  if (!params.graphicsRef) {
    return <ModelPaneviewHeaderSurface api={api} entryPath={params.entryPath} />;
  }

  return <LiveModelPaneviewHeader api={api} entryPath={params.entryPath} graphicsRef={params.graphicsRef} />;
}

function LiveModelPaneviewHeader({
  api,
  entryPath,
  graphicsRef,
}: {
  readonly api: PaneviewPanelApi;
  readonly entryPath: string;
  readonly graphicsRef: GraphicsRef;
}): React.JSX.Element {
  const modelRef = useSelector(
    graphicsRef,
    (state) => state.context.modelInteractionRef as ModelInteractionRef | undefined,
  );

  if (!modelRef) {
    return <ModelPaneviewHeaderSurface api={api} entryPath={entryPath} />;
  }

  return <LiveModelPaneviewHeaderState api={api} entryPath={entryPath} graphicsRef={graphicsRef} modelRef={modelRef} />;
}

function LiveModelPaneviewHeaderState({
  api,
  entryPath,
  graphicsRef,
  modelRef,
}: {
  readonly api: PaneviewPanelApi;
  readonly entryPath: string;
  readonly graphicsRef: GraphicsRef;
  readonly modelRef: ModelInteractionRef;
}): React.JSX.Element {
  const unitId = useModelUnitId(entryPath, graphicsRef);
  const unitState = useSelector(modelRef, (state) => getModelInteractionUnitState(state.context, unitId));
  const root = unitState.manifest?.nodesById[unitState.manifest.rootId];

  return (
    <ModelPaneviewHeaderSurface
      api={api}
      entryPath={entryPath}
      count={root?.childIds.length ?? 0}
      hiddenComponentCount={unitState.hiddenComponentIds.length}
      onShowHiddenComponents={() => {
        graphicsRef.send({ type: 'showHiddenModelComponents', unitId, source: 'explorer' });
      }}
    />
  );
}

function ModelPaneviewHeaderSurface({
  api,
  entryPath,
  count = 0,
  hiddenComponentCount = 0,
  onShowHiddenComponents,
}: {
  readonly api: PaneviewPanelApi;
  readonly entryPath: string;
  readonly count?: number;
  readonly hiddenComponentCount?: number;
  readonly onShowHiddenComponents?: () => void;
}): React.JSX.Element {
  return (
    <PaneSurface surface='content'>
      <PaneviewHeader api={api} title={entryPath}>
        <PaneviewHeaderControls>
          <span className='shrink-0 text-xs text-muted-foreground'>({count})</span>
          {hiddenComponentCount > 0 ? (
            <PaneviewHeaderAction
              aria-label={`Show hidden components in ${entryPath}`}
              tooltip='Show hidden components'
              onClick={onShowHiddenComponents}
            >
              <Eye />
            </PaneviewHeaderAction>
          ) : undefined}
        </PaneviewHeaderControls>
      </PaneviewHeader>
    </PaneSurface>
  );
}

/**
 * A hosted unit's header action: Show hidden components, while any is hidden, as the desktop section header's eye.
 *
 * @internal
 * @returns The action, or nothing.
 */
export function HostedModelUnitActions({
  entryPath,
  graphicsRef,
}: {
  readonly entryPath: string;
  readonly graphicsRef: GraphicsRef;
}): React.JSX.Element | undefined {
  const modelRef = useSelector(
    graphicsRef,
    (state) => state.context.modelInteractionRef as ModelInteractionRef | undefined,
  );
  return modelRef ? (
    <HostedShowHidden entryPath={entryPath} graphicsRef={graphicsRef} modelRef={modelRef} />
  ) : undefined;
}

function HostedShowHidden({
  entryPath,
  graphicsRef,
  modelRef,
}: {
  readonly entryPath: string;
  readonly graphicsRef: GraphicsRef;
  readonly modelRef: ModelInteractionRef;
}): React.JSX.Element | undefined {
  const unitId = useModelUnitId(entryPath, graphicsRef);
  const hiddenCount = useSelector(
    modelRef,
    (state) => getModelInteractionUnitState(state.context, unitId).hiddenComponentIds.length,
  );
  if (hiddenCount === 0) {
    return undefined;
  }
  return (
    <ControlSurface surface='chrome' controlSize='chrome'>
      <PaneButton
        aria-label={`Show hidden components in ${entryPath}`}
        onClick={() => {
          graphicsRef.send({ type: 'showHiddenModelComponents', unitId, source: 'explorer' });
        }}
      >
        <Eye aria-hidden />
      </PaneButton>
    </ControlSurface>
  );
}

/**
 * The Properties section body: the selected part's facts and preview.
 *
 * @internal
 * @returns The section body.
 */
export function ModelPropertiesPaneviewPanel({
  params,
}: {
  readonly params: ModelPropertiesPanelParams;
}): React.JSX.Element {
  return (
    <div
      role='group'
      aria-label='Properties'
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrollable column must be keyboard reachable (WCAG 2.1.1), even when it holds no control, as the empty state on a half-height phone sheet
      tabIndex={0}
      className={cn(
        'h-full overflow-y-auto! scroll-shadows-y outline-none focus-visible:focus-outline',
        paneviewAttachedBodyClassName,
      )}
    >
      {params.board === undefined ? (
        <PartPropertiesPanel
          node={params.selected?.node}
          entryPath={params.selected?.entryPath}
          preview={params.preview}
          onOpenPreview={params.onOpenPreview}
          onRetryPreview={params.onRetryPreview}
          onPreviewDecodeError={params.onPreviewDecodeError}
          onPreviewDecoded={params.onPreviewDecoded}
        />
      ) : (
        <BoardPropertiesPanel params={params} board={params.board} />
      )}
    </div>
  );
}

/**
 * The Properties section on a board: the selected part with its Electrical and Pins sections, or the card of the
 * selected pad, trace, via or pour, or of the one highlighted net. A net in it toggles that net's highlight.
 *
 * @param props - The section's params and the board's unit.
 * @returns The panel.
 */
function BoardPropertiesPanel({
  params,
  board,
}: {
  readonly params: ModelPropertiesPanelParams;
  readonly board: NonNullable<ModelPropertiesPanelParams['board']>;
}): React.JSX.Element {
  const { graphicsRef, unitId } = board;
  const modelRef = useSelector(
    graphicsRef,
    (state) => state.context.modelInteractionRef as ModelInteractionRef | undefined,
  );
  const unit = useSelector(modelRef, (state) =>
    state === undefined ? undefined : getModelInteractionUnitState(state.context, unitId),
  );
  const lengthUnit = useSelector(graphicsRef, (state) => state.context.displayUnits.length);
  const document = inspectedElectricalDocument(unit?.manifest);
  const highlightedNetIds = unit?.highlightedNetIds;
  const onToggleNetHighlight = useCallback(
    (netId: ElectricalNetId) => {
      graphicsRef.send({
        type: 'setHighlightedModelNets',
        unitId,
        netIds: highlightedNetIds?.includes(netId) ? [] : [netId],
        source: 'explorer',
      });
    },
    [graphicsRef, highlightedNetIds, unitId],
  );
  const selectedId = unit?.selectedComponentIds.at(-1);
  // The section's part is the board's own selection, so a pad of a part reads with that part.
  const node = selectedId === undefined ? undefined : unit?.manifest?.nodesById[selectedId];
  // Path and preview come from the board's own unit: another unit's selection names another file and another part.
  const isSameSelection =
    node !== undefined && params.selected?.unitId === unitId && params.selected.node.id === node.id;
  return (
    <PartPropertiesPanel
      node={node}
      entryPath={board.entryPath}
      preview={isSameSelection ? params.preview : undefined}
      onOpenPreview={isSameSelection ? params.onOpenPreview : undefined}
      onRetryPreview={isSameSelection ? params.onRetryPreview : undefined}
      onPreviewDecodeError={isSameSelection ? params.onPreviewDecodeError : undefined}
      onPreviewDecoded={isSameSelection ? params.onPreviewDecoded : undefined}
      electrical={
        document === undefined
          ? undefined
          : {
              document,
              ...(unit?.selectedFeatureId === undefined ? {} : { featureId: unit.selectedFeatureId }),
              highlightedNetIds: highlightedNetIds ?? [],
              onToggleNetHighlight,
              unit: lengthUnit,
            }
      }
    />
  );
}

/**
 * The Properties section header.
 *
 * @internal
 * @returns The Paneview header element.
 */
export function ModelPropertiesPaneviewHeader({ api }: { readonly api: PaneviewPanelApi }): React.JSX.Element {
  return <PaneviewHeader api={api} title='Properties' />;
}

const componentKey = (node: GeometryComponentNode): string => node.id;
const partKey = (id: string): string => id;

function MissingPartList({
  manifest,
  ids,
  graphicsRef,
  unitId,
  entryPath,
  onReveal,
}: {
  readonly manifest: GeometryComponentManifest;
  readonly ids: readonly string[];
  readonly graphicsRef: GraphicsRef;
  readonly unitId: string;
  readonly entryPath: string;
  readonly onReveal: ((target: ModelComponentTarget) => void) | undefined;
}): React.JSX.Element {
  const renderItem = useCallback(
    (_index: number, id: string) => (
      <Button
        type='button'
        variant='ghost'
        size='xs'
        className='w-full justify-start text-left font-normal hover:bg-sidebar-accent dark:hover:bg-sidebar-accent'
        onClick={() => {
          graphicsRef.send({ type: 'selectModelComponent', unitId, componentId: id, source: 'explorer' });
          onReveal?.({ entryPath, unitId, componentId: id });
        }}
      >
        <span className='truncate'>{manifest.nodesById[id]?.name ?? id}</span>
      </Button>
    ),
    [entryPath, graphicsRef, manifest, onReveal, unitId],
  );
  return (
    <PaneVirtualList
      data={ids}
      getItemKey={partKey}
      itemContent={renderItem}
      ariaLabel='Parts with unknown weight'
      className='h-32'
    />
  );
}

/**
 * A hosted unit's weight footer: how many parts' weights are known, and the Missing list of the rest.
 *
 * @param props - The unit's manifest, its leaf parts and what a chosen part selects and reveals.
 * @returns The footer.
 */
function HostedMissingParts(props: MissingPartProperties): React.JSX.Element {
  return (
    <div className='flex min-w-0 items-center justify-between gap-2 border-t px-4 py-1 text-sm text-muted-foreground pointer-coarse:py-2.5'>
      <span className='truncate'>Weight · 0 of {props.ids.length} parts known</span>
      {props.ids.length > 0 ? <MissingPartPicker {...props} /> : null}
    </div>
  );
}

type MissingPartProperties = {
  readonly manifest: GeometryComponentManifest;
  readonly ids: readonly string[];
  readonly graphicsRef: GraphicsRef;
  readonly unitId: string;
  readonly entryPath: string;
  readonly onReveal: ((target: ModelComponentTarget) => void) | undefined;
};

/**
 * A hosted unit's parts with unknown weight: a Missing button that pushes a page of part rows (the shared rich rows);
 * choosing one selects and reveals the part.
 */
function MissingPartPicker({
  manifest,
  ids,
  graphicsRef,
  unitId,
  entryPath,
  onReveal,
}: MissingPartProperties): React.JSX.Element {
  const groups = useMemo(
    (): ComboBoxGroup[] => [
      {
        key: 'missing',
        rows: ids.map((id) => ({
          value: id,
          title: manifest.nodesById[id]?.name ?? id,
          leading: { icon: <Box aria-hidden /> },
        })),
      },
    ],
    [ids, manifest],
  );
  return (
    <ComboBoxResponsive
      groups={groups}
      title='Parts with unknown weight'
      description='Choose a part to select it on the model.'
      searchPlaceHolder='Search parts…'
      emptyListMessage='No parts found.'
      onSelect={(id) => {
        graphicsRef.send({ type: 'selectModelComponent', unitId, componentId: id, source: 'explorer' });
        onReveal?.({ entryPath, unitId, componentId: id });
      }}
    >
      {/* An inline link in the footer's touch row, its 44 px target reaching above and below it (Rule 1). */}
      <Button type='button' variant='link' size='inline' className='touch-target shrink-0 touch-reach-y-2.5'>
        Missing
      </Button>
    </ComboBoxResponsive>
  );
}

function ComponentRows({
  ariaLabel,
  manifest,
  nodes,
  query,
  graphicsRef,
  unitId,
  hoveredComponentId,
  selectedComponentIds,
  hiddenComponentIds,
  isolatedComponentIds,
  focusedComponentId,
  opacityByComponentId,
  rootDepth,
  revealTarget,
  previews,
  onRetryPreview,
  onPreviewDecodeError,
  onPreviewDecoded,
}: {
  readonly ariaLabel: string;
  readonly manifest: GeometryComponentManifest;
  readonly nodes: GeometryComponentNode[];
  readonly query: string;
  readonly graphicsRef: GraphicsRef;
  readonly unitId: string;
  readonly hoveredComponentId: string | undefined;
  readonly selectedComponentIds: readonly string[];
  readonly hiddenComponentIds: readonly string[];
  readonly isolatedComponentIds: readonly string[];
  readonly focusedComponentId: string | undefined;
  readonly opacityByComponentId: Readonly<Record<string, number>>;
  readonly rootDepth: number;
  readonly revealTarget: ModelComponentRevealTarget | undefined;
  readonly previews: ReadonlyMap<string, PartThumbnailState>;
  readonly onRetryPreview?: (id: string) => void;
  readonly onPreviewDecodeError?: (id: string, bytes: Uint8Array<ArrayBuffer>) => void;
  readonly onPreviewDecoded?: (id: string, bytes: Uint8Array<ArrayBuffer>) => void;
}): React.JSX.Element {
  const selected = useMemo(() => new Set(selectedComponentIds), [selectedComponentIds]);
  const hidden = useMemo(() => new Set(hiddenComponentIds), [hiddenComponentIds]);
  const isolated = useMemo(() => new Set(isolatedComponentIds), [isolatedComponentIds]);
  const hasOpacityOverrides = Object.keys(opacityByComponentId).length > 0;
  const reveal = useMemo(
    () => (revealTarget ? { key: revealTarget.componentId, requestId: revealTarget.requestId } : undefined),
    [revealTarget],
  );
  const renderItem = useCallback(
    (_index: number, node: GeometryComponentNode) => (
      <ComponentRow
        manifest={manifest}
        node={node}
        query={query}
        graphicsRef={graphicsRef}
        unitId={unitId}
        rootDepth={rootDepth}
        hoveredComponentId={hoveredComponentId}
        isSelected={selected.has(node.id)}
        isHidden={hidden.has(node.id)}
        isIsolated={isolated.has(node.id)}
        isFocused={focusedComponentId === node.id}
        hasHiddenComponents={hidden.size > 0}
        hasOpacityOverrides={hasOpacityOverrides}
        opacity={opacityByComponentId[node.id] ?? 1}
        preview={previews.get(node.id)}
        onRetryPreview={onRetryPreview}
        onPreviewDecodeError={onPreviewDecodeError}
        onPreviewDecoded={onPreviewDecoded}
      />
    ),
    [
      focusedComponentId,
      graphicsRef,
      hasOpacityOverrides,
      hidden,
      hoveredComponentId,
      isolated,
      manifest,
      opacityByComponentId,
      query,
      rootDepth,
      selected,
      previews,
      onRetryPreview,
      onPreviewDecodeError,
      onPreviewDecoded,
      unitId,
    ],
  );
  return (
    <PaneVirtualList
      enableKeyboardNavigation
      data={nodes}
      getItemKey={componentKey}
      itemContent={renderItem}
      ariaLabel={ariaLabel}
      itemSpacing='compact'
      className='h-full'
      reveal={reveal}
      focusSelector='[data-model-part-button]'
      increaseViewportBy={previewLookahead}
    />
  );
}

/**
 * The pane's state when no entry renders components.
 *
 * @internal
 * @returns A bordered panel empty state.
 */
export function ExplorerEmptyState(): React.JSX.Element {
  return (
    <div className='size-full p-2'>
      {/* Explains when parts appear (PN-TREE-3). */}
      <PanelEmptyState
        icon={Box}
        title='No model components available'
        description='Parts appear here after the model renders.'
        className='rounded-xl border bg-card'
      />
    </div>
  );
}

function ExplorerUnavailableState(): React.JSX.Element {
  return <PanelEmptyState icon={Box} title='Open renderer to inspect components' className='min-h-16 break-all' />;
}

function ExplorerNoPartsState(): React.JSX.Element {
  return <PanelEmptyState icon={Box} title='No placed parts' className='min-h-16 break-all' />;
}

function ExplorerNoMatchesState(): React.JSX.Element {
  return <PanelEmptyState icon={Box} title='No matching parts' className='min-h-16 break-all' />;
}
