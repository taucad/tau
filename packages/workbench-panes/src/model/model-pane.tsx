import { cn } from '@taucad/ui/utils/cn';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { PaneviewPanel } from 'dockview-react';
import type { PaneviewApi } from 'dockview-react';
import type { GeometryComponentNode } from '@taucad/types';
import { SearchInput } from '@taucad/ui/components/search-input';
import { PaneSearchRegion } from '@taucad/ui/components/pane-search';
import type { PartThumbnailState } from '@taucad/viewer/cad/part-thumbnail-state';
import type { WorkbenchUnit } from '#host/workbench-host.jsx';
import { useWorkbenchPanesHost } from '#host/workbench-host.jsx';
import type { ModelComponentTarget, ModelLayerView, ModelPanelLayout } from '#model/model-source.js';
import { ModelLayersPaneviewHeader, ModelLayersPaneviewPanel, useLayerViews } from '#model/layers-section.jsx';
import type { ModelLayersPanelParams } from '#model/layers-section.jsx';
import type {
  ModelComponentRevealTarget,
  ModelPaneviewPanelParams,
  ModelPropertiesPanelParams,
} from '#model/model-unit-section.jsx';
import {
  ExplorerEmptyState,
  HostedModelUnitActions,
  ModelPaneviewHeader,
  ModelPaneviewPanel,
  ModelPropertiesPaneviewHeader,
  ModelPropertiesPaneviewPanel,
} from '#model/model-unit-section.jsx';
import { isPreviewablePart } from '#model/visible-components.js';
import { Paneview } from '#paneview/paneview.jsx';
import { HostedUnitPane } from '#paneview/hosted-unit.jsx';
import { PaneHeaderFill, useIsPaneHeaderHosted } from '#paneview/pane-header-slots.jsx';
import { paneviewAttachedSurfaceStyleOverrides, paneviewHeaderSize } from '#paneview/paneview-header.jsx';
import { PaneSurface } from '#components/pane-surface.jsx';

const defaultLayout: ModelPanelLayout = {
  savedState: {},
  connectApi() {
    /* The host keeps no layout. */
  },
};
const useDefaultLayout = (): ModelPanelLayout => defaultLayout;
const noLayerViews: readonly ModelLayerView[] = [];
const useNoLayerViews = (): readonly ModelLayerView[] => noLayerViews;

/**
 * The root font size in px; 16 where there is no document (SSR).
 *
 * @returns The root font size, in px.
 */
function readRootFontSize(): number {
  if (typeof document === 'undefined') {
    return 16;
  }
  const rootFontSize = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
  return Number.isFinite(rootFontSize) && rootFontSize > 0 ? rootFontSize : 16;
}

/**
 * Whether the primary pointer is coarse; false where there is no window (SSR) or no `matchMedia` (jsdom).
 *
 * @returns Whether the pointer is coarse.
 */
function isCoarsePointer(): boolean {
  return typeof globalThis.matchMedia === 'function' ? globalThis.matchMedia('(pointer: coarse)').matches : false;
}

const subscribeCoarsePointer = (onChange: () => void): (() => void) => {
  if (typeof globalThis.matchMedia !== 'function') {
    return () => undefined;
  }
  const query = globalThis.matchMedia('(pointer: coarse)');
  query.addEventListener('change', onChange);
  return () => {
    query.removeEventListener('change', onChange);
  };
};

const readServerCoarsePointer = (): boolean => false;

/**
 * The smallest body of an entry section, in px: one part row whole, with the weight footer under it.
 *
 * The row is its 80 px preview plus `py-1` (0.5rem), inside the scroller's `p-2` (1rem); the footer is one `text-xs`
 * line (1rem) with `py-1` (0.5rem) and a 1 px border, or under a coarse pointer Missing's chip (1.5rem) with `py-2.5`
 * (1.25rem). Only the preview is fixed in px, so the floor follows the root font size: at 200% text a 144 px body clips the
 * row.
 *
 * @param rootFontSize - The root font size, in px.
 * @param isCoarse - Whether the pointer is coarse.
 * @returns The floor, in px.
 */
function unitMinimumBodySize(rootFontSize: number, isCoarse = isCoarsePointer()): number {
  /* Under its 1 px rule (in the 81): one `text-xs` line with `py-1`, or under a coarse pointer Missing's 1.5rem chip
     with `py-2.5`, 2.75rem (44 px at a 16 px root). */
  const footer = (isCoarse ? 2.75 : 1.5) * rootFontSize;
  return Math.max(144, Math.ceil(81 + 1.5 * rootFontSize + footer));
}

/**
 * A section header's size, in px. Under a coarse pointer the header is a 44px touch row (Mobile UI Policy, Rules 1 and
 * 2): its disclosure button draws 44 high, so its tap needs no reach past the header's clipped box. Dockview allocates
 * the header with the gap above it ({@link paneviewHeaderSize} is 40 with the 8px gap), so the coarse size is 52. A fine
 * pointer keeps the 32px header.
 *
 * @param isCoarse - Whether the pointer is coarse.
 * @returns The header size Dockview allocates, in px.
 */
function modelHeaderSize(isCoarse = isCoarsePointer()): number {
  return isCoarse ? 52 : paneviewHeaderSize;
}

/* The header box that matches {@link modelHeaderSize} under a coarse pointer. Its 1px edge is an inset shadow there,
   not a border, so the disclosure button inside fills the whole 44px box, open or closed (Rules 1 and 2). */
const coarseHeaderClassName = cn(
  // oxlint-disable-next-line tau-lint/no-arbitrary-pixel-size -- Dockview allocates modelHeaderSize physical pixels, including the shared gap.
  'pointer-coarse:[&_[data-slot=paneview-header]]:h-[calc(52px-var(--pane-unit-gap))]!',
  'pointer-coarse:[&_[data-slot=paneview-header]]:border-0!',
  'pointer-coarse:[&_[data-slot=paneview-header][data-state=open]]:shadow-[inset_0_1px_var(--border),inset_1px_0_var(--border),inset_-1px_0_var(--border)]!',
);

/** The smallest body of the Layers section, in px: its presets and two rows. */
const layersMinimumBodySize = 128;

/** The smallest body of the Properties section, in px. */
const propertiesMinimumBodySize = 160;

/**
 * Set each section's floor: an entry section's is {@link unitMinimumBodySize} for the current root font size, the
 * Properties section's {@link propertiesMinimumBodySize}. When the Paneview is too short to hold every header over
 * those floors (the phone sheet at half), the floors shrink in proportion until it does, so no section header is clipped
 * off the bottom and each body scrolls instead (#2291). Setting a section's size makes the Paneview clamp it again, so
 * a section now under its floor grows and the others give way.
 *
 * @param api - The Paneview, once it is ready.
 * @param entryPaths - The entry sections to fit.
 */
function fitMinimumBodySizes(api: PaneviewApi | undefined, entryPaths: readonly string[]): void {
  if (!api) {
    return;
  }
  const isCoarse = isCoarsePointer();
  const unitFloor = unitMinimumBodySize(readRootFontSize(), isCoarse);
  const floors = new Map<string, number>([
    ...entryPaths.map((entryPath): [string, number] => [entryPath, unitFloor]),
    ['properties', propertiesMinimumBodySize],
  ]);
  const wanted = [...floors.values()].reduce((sum, floor) => sum + floor, 0);
  const room = Math.max(0, api.height - modelHeaderSize(isCoarse) * floors.size);
  const isShort = api.height > 0 && room < wanted;
  /* Under a coarse pointer a part row must stay whole to be tapped (its actions' 44px targets reach to its edges), so
     the Properties floor gives way first and the entry sections share what is left; a fine pointer shrinks every floor
     in proportion. */
  const entryWanted = unitFloor * entryPaths.length;
  const isEntriesFirst = isCoarse && isShort;
  const entryScale = isEntriesFirst ? Math.min(1, room / Math.max(1, entryWanted)) : isShort ? room / wanted : 1;
  const propertiesFloor = isEntriesFirst
    ? Math.max(0, room - entryWanted)
    : Math.floor(propertiesMinimumBodySize * entryScale);
  const changed = [...floors].flatMap(([id, floor]) => {
    const panel = api.getPanel(id);
    const minimumBodySize = id === 'properties' ? Math.min(floor, propertiesFloor) : Math.floor(floor * entryScale);
    if (!(panel instanceof PaneviewPanel) || panel.minimumBodySize === minimumBodySize) {
      return [];
    }
    panel.minimumBodySize = minimumBodySize;
    return [panel];
  });
  for (const panel of changed) {
    panel.api.setSize({ size: panel.size });
  }
}

function getInitialPanelOptions(
  saved: ModelPanelLayout['savedState'],
  panelId: string,
  defaults: { isExpanded: boolean; size?: number },
): { isExpanded: boolean; size?: number } {
  const entry = saved[panelId];
  if (!entry) {
    return defaults;
  }
  return { isExpanded: entry.isExpanded, size: entry.size };
}

/**
 * The Model pane body: one filter over a section per geometry entry (its component tree) and a Properties section
 * for the selected part. Units come from the host's `useUnits`, everything else from its {@link ModelSource}.
 *
 * @param props - Called when a reveal request needs the pane on screen.
 * @returns The filter over the entry sections and the Properties section.
 * @public
 */
export function ModelPane({ onRequestOpen }: { readonly onRequestOpen?: () => void }): React.JSX.Element {
  const host = useWorkbenchPanesHost();
  const units = host.useUnits();
  const reveal = host.model?.reveal;
  const [query, setQuery] = useState('');
  const [revealTarget, setRevealTarget] = useState<ModelComponentRevealTarget>();
  const revealComponent = useCallback(
    (target: ModelComponentTarget) => {
      onRequestOpen?.();
      setQuery('');
      setRevealTarget((current) => ({
        entryPath: target.entryPath,
        unitId: target.unitId,
        componentId: target.componentId,
        requestId: (current?.requestId ?? 0) + 1,
      }));
    },
    [onRequestOpen],
  );
  useEffect(() => reveal?.subscribe(revealComponent), [reveal, revealComponent]);
  const filterRef = useRef<HTMLDivElement>(null);
  const sectionsRef = useRef<HTMLDivElement>(null);
  const paneviewApiRef = useRef<PaneviewApi | undefined>(undefined);
  // The filter's height is in rem, so it resizes exactly when the root font size does (browser text size, zoom
  // settings): the entry sections' floors follow it in the same frame, before the enlarged rows paint clipped. The
  // sections' own box resizes with the sheet or panel that holds them, which the floors also fit.
  useEffect(() => {
    const filter = filterRef.current;
    const sections = sectionsRef.current;
    if (!filter || !sections || typeof ResizeObserver === 'undefined') {
      return;
    }
    const entryPaths = units.map(({ entryPath }) => entryPath);
    const observer = new ResizeObserver(() => {
      fitMinimumBodySizes(paneviewApiRef.current, entryPaths);
    });
    observer.observe(filter);
    observer.observe(sections);
    return () => {
      observer.disconnect();
    };
  }, [units]);

  return (
    <PaneSurface>
      <div data-slot='model-panel-body' className='flex size-full min-h-0 flex-col overflow-hidden bg-sidebar text-sm'>
        <PaneSearchRegion ref={filterRef} data-slot='model-filter' className='shrink-0 bg-sidebar px-2 pt-2'>
          <SearchInput
            aria-label='Filter parts'
            placeholder='Filter parts…'
            value={query}
            /* A coarse pointer's tap host: 4px above and below the field (32px from `md` up), over the gap under it (Rule 1). */
            containerClassName='touch-reach-y-1 pointer-coarse:z-1'
            fieldSize='dense'
            className='min-w-0'
            onChange={(event) => {
              setQuery(event.target.value);
            }}
            onClear={() => {
              setQuery('');
            }}
          />
        </PaneSearchRegion>
        <div ref={sectionsRef} className='min-h-0 flex-1 overflow-hidden'>
          {units.length === 0 ? (
            <ExplorerEmptyState />
          ) : (
            <ModelUnits
              paneviewApiRef={paneviewApiRef}
              units={units}
              query={query}
              revealTarget={revealTarget}
              onReveal={reveal?.request ?? revealComponent}
            />
          )}
        </div>
      </div>
    </PaneSurface>
  );
}

type ModelUnitsProperties = {
  /** Filled with the Paneview's api once it is ready, for the text-size floors the pane keeps. */
  readonly paneviewApiRef: React.RefObject<PaneviewApi | undefined>;
  readonly units: readonly WorkbenchUnit[];
  readonly query: string;
  readonly revealTarget: ModelComponentRevealTarget | undefined;
  readonly onReveal: (target: ModelComponentTarget) => void;
};

/**
 * The entries' trees: under a hosted header (a phone drawer) the shared hosted-unit pane with one model's tree filling
 * the drawer and its parts' properties a page of each part's ⋯ menu; elsewhere a section per entry and Properties.
 *
 * @param properties - The entries, the filter and the reveal.
 * @returns The trees.
 */
function ModelUnits(properties: ModelUnitsProperties): React.JSX.Element {
  const isHosted = useIsPaneHeaderHosted();
  if (isHosted) {
    return <HostedModelTree {...properties} />;
  }
  return <ModelPaneview {...properties} />;
}

/**
 * One model's tree under a hosted header, with the model pill when there are several (Mobile UI Policy, Rule 14).
 *
 * @param props - The entries, the filter and the reveal.
 * @returns The hosted tree.
 */
function HostedModelTree({
  units,
  query,
  revealTarget,
  onReveal,
}: Omit<ModelUnitsProperties, 'paneviewApiRef'>): React.JSX.Element {
  return (
    <HostedUnitPane units={units} description='Choose the model whose parts to show.' request={revealTarget}>
      {({ entryPath, graphicsRef }) => (
        <>
          {graphicsRef === undefined ? null : (
            <PaneHeaderFill name='end'>
              <HostedModelUnitActions entryPath={entryPath} graphicsRef={graphicsRef} />
            </PaneHeaderFill>
          )}
          <div data-slot='model-hosted-unit' className='size-full min-h-0'>
            <ModelPaneviewPanel
              key={entryPath}
              params={{
                entryPath,
                graphicsRef,
                query,
                revealTarget: revealTarget?.entryPath === entryPath ? revealTarget : undefined,
                onReveal,
                isHosted: true,
              }}
            />
          </div>
        </>
      )}
    </HostedUnitPane>
  );
}

function ModelPaneview({
  paneviewApiRef,
  units,
  query,
  revealTarget,
  onReveal,
}: ModelUnitsProperties): React.JSX.Element {
  const source = useWorkbenchPanesHost().model;
  const usePanelLayout = source?.usePanelLayout ?? useDefaultLayout;
  const { savedState, connectApi } = usePanelLayout();
  // The panes whose drawings list layers: the host's panes, else the panes the units name (charter W9).
  const useHostLayerViews = source?.useLayerViews ?? useNoLayerViews;
  const hostLayerViews = useHostLayerViews();
  const unitLayerViews = useMemo(
    () =>
      units.flatMap(({ entryPath, graphicsRef }): ModelLayerView[] =>
        graphicsRef === undefined ? [] : [{ title: entryPath, graphicsRef }],
      ),
    [units],
  );
  const layerViews = useLayerViews(source?.useLayerViews === undefined ? unitLayerViews : hostLayerViews);
  const hasLayers = layerViews.length > 0;
  /* Dockview fixes a section's header size when the section is added, so a change of primary pointer remounts the
     Paneview with the other header size (its saved layout restores the sections). */
  const isCoarse = useSyncExternalStore(subscribeCoarsePointer, isCoarsePointer, readServerCoarsePointer);
  const paneviewKey = useMemo(
    // The Layers section comes and goes with a board drawing: the Paneview remounts, and its saved layout restores it.
    () =>
      [
        isCoarse ? 'coarse' : 'fine',
        hasLayers ? 'layers' : 'no-layers',
        ...units.map(({ entryPath }) => entryPath),
      ].join('\0'),
    [hasLayers, isCoarse, units],
  );
  const [selected, setSelected] = useState<ModelPropertiesPanelParams['selected'] & { readonly unitId: string }>();
  const [preview, setPreview] = useState<{
    readonly unitId: string;
    readonly componentId: string;
    readonly state: PartThumbnailState | undefined;
    readonly retry: () => void;
    readonly decodeError: () => void;
    readonly decoded: () => void;
  }>();
  const visibleSelection =
    selected && units.some(({ entryPath }) => entryPath === selected.entryPath) ? selected : undefined;
  // The board whose pad, trace, via, pour or net the Properties section describes (charter D14).
  const [boardSelection, setBoardSelection] = useState<{ readonly unitId: string; readonly entryPath: string }>();
  const onBoardSelectionChange = useCallback<NonNullable<ModelPaneviewPanelParams['onBoardSelectionChange']>>(
    ({ unitId, entryPath, isSelected }) => {
      setBoardSelection((current) =>
        isSelected ? { unitId, entryPath } : current?.unitId === unitId ? undefined : current,
      );
    },
    [],
  );
  const boardGraphicsRef = units.find(({ entryPath }) => entryPath === boardSelection?.entryPath)?.graphicsRef;
  const board = useMemo(
    () =>
      boardSelection && boardGraphicsRef
        ? { graphicsRef: boardGraphicsRef, unitId: boardSelection.unitId, entryPath: boardSelection.entryPath }
        : undefined,
    [boardGraphicsRef, boardSelection],
  );
  // Each unit's last reported part, so a report that only repeats it (a new manifest of the same file) takes nothing.
  const reportedParts = useRef(new Map<string, string | undefined>());
  const onSelectionChange = useCallback(
    (unitId: string, node: GeometryComponentNode | undefined, entryPath: string) => {
      setSelected((current) => (node ? { unitId, node, entryPath } : current?.unitId === unitId ? undefined : current));
      const isNewPart = node !== undefined && reportedParts.current.get(unitId) !== node.id;
      reportedParts.current.set(unitId, node?.id);
      // Properties has one target: a part newly selected in another unit takes it from the board, which takes it back
      // on its own next selection or highlight.
      if (isNewPart) {
        setBoardSelection((current) => (current === undefined || current.unitId === unitId ? current : undefined));
      }
    },
    [],
  );
  const onPreviewChange = useCallback(
    ({
      unitId,
      componentId,
      preview: state,
      retry,
      decodeError,
      decoded,
    }: Parameters<NonNullable<ModelPaneviewPanelParams['onPreviewChange']>>[0]) => {
      if (selected?.unitId !== unitId || selected.node.id !== componentId) {
        return;
      }
      setPreview({ unitId, componentId, state, retry, decodeError, decoded });
    },
    [selected],
  );
  const selectedPreview =
    preview?.unitId === visibleSelection?.unitId && preview?.componentId === visibleSelection?.node.id
      ? preview
      : undefined;
  const openPartGallery = source?.openPartGallery;
  const hasThumbnails = source?.useThumbnails !== undefined;
  const selectedGraphicsRef = units.find(({ entryPath }) => entryPath === visibleSelection?.entryPath)?.graphicsRef;
  const onOpenPreview = useMemo(
    () =>
      openPartGallery &&
      hasThumbnails &&
      selectedGraphicsRef &&
      visibleSelection &&
      isPreviewablePart(visibleSelection.node)
        ? (origin: HTMLElement) => {
            openPartGallery({
              graphicsRef: selectedGraphicsRef,
              unitId: visibleSelection.unitId,
              componentId: visibleSelection.node.id,
              source: 'explorer',
              origin,
            });
          }
        : undefined,
    [hasThumbnails, openPartGallery, selectedGraphicsRef, visibleSelection],
  );

  const handleReady = useCallback(
    ({ api }: { api: PaneviewApi }) => {
      paneviewApiRef.current = api;
      connectApi(api);

      for (const { entryPath, graphicsRef } of units) {
        const initial = getInitialPanelOptions(savedState, entryPath, { isExpanded: true, size: 200 });
        api.addPanel({
          id: entryPath,
          title: entryPath,
          component: 'modelPanel',
          headerComponent: 'modelHeader',
          headerSize: modelHeaderSize(),
          isExpanded: initial.isExpanded,
          minimumBodySize: unitMinimumBodySize(readRootFontSize()),
          size: initial.size,
          params: {
            entryPath,
            graphicsRef,
            query,
            revealTarget,
            onReveal,
            onSelectionChange,
            onBoardSelectionChange,
            onPreviewChange,
          } satisfies ModelPaneviewPanelParams,
        });
      }
      if (layerViews.length > 0) {
        const layersInitial = getInitialPanelOptions(savedState, 'layers', { isExpanded: true, size: 320 });
        api.addPanel({
          id: 'layers',
          title: 'Layers',
          component: 'layersPanel',
          headerComponent: 'layersHeader',
          headerSize: modelHeaderSize(),
          isExpanded: layersInitial.isExpanded,
          minimumBodySize: layersMinimumBodySize,
          size: layersInitial.size,
          params: { views: layerViews } satisfies ModelLayersPanelParams,
        });
      }
      const initial = getInitialPanelOptions(savedState, 'properties', { isExpanded: true, size: 392 });
      api.addPanel({
        id: 'properties',
        title: 'Properties',
        component: 'propertiesPanel',
        headerComponent: 'propertiesHeader',
        headerSize: modelHeaderSize(),
        isExpanded: initial.isExpanded,
        minimumBodySize: propertiesMinimumBodySize,
        size: initial.size,
        params: {
          selected: visibleSelection,
          board,
          preview: selectedPreview?.state,
          onOpenPreview,
          onRetryPreview: selectedPreview?.retry,
          onPreviewDecodeError: selectedPreview?.decodeError,
          onPreviewDecoded: selectedPreview?.decoded,
        } satisfies ModelPropertiesPanelParams,
      });
    },
    [
      board,
      connectApi,
      onBoardSelectionChange,
      units,
      layerViews,
      onOpenPreview,
      onPreviewChange,
      onReveal,
      onSelectionChange,
      selectedPreview,
      query,
      revealTarget,
      savedState,
      visibleSelection,
    ],
  );

  useEffect(() => {
    const api = paneviewApiRef.current;
    if (!api) {
      return;
    }

    for (const { entryPath, graphicsRef } of units) {
      api.getPanel(entryPath)?.api.updateParameters({
        entryPath,
        graphicsRef,
        query,
        revealTarget: revealTarget?.entryPath === entryPath ? revealTarget : undefined,
        onReveal,
        onSelectionChange,
        onBoardSelectionChange,
        onPreviewChange,
      });
    }
  }, [units, onBoardSelectionChange, onPreviewChange, onReveal, onSelectionChange, query, revealTarget]);

  useEffect(() => {
    paneviewApiRef.current?.getPanel('layers')?.api.updateParameters({ views: layerViews });
  }, [layerViews]);

  useEffect(() => {
    paneviewApiRef.current?.getPanel('properties')?.api.updateParameters({
      selected: visibleSelection,
      board,
      preview: selectedPreview?.state,
      onOpenPreview,
      onRetryPreview: selectedPreview?.retry,
      onPreviewDecodeError: selectedPreview?.decodeError,
      onPreviewDecoded: selectedPreview?.decoded,
    });
  }, [board, onOpenPreview, selectedPreview, visibleSelection]);

  useEffect(() => {
    if (!revealTarget) {
      return;
    }
    paneviewApiRef.current?.getPanel(revealTarget.entryPath)?.api.setExpanded(true);
  }, [revealTarget]);

  return (
    <Paneview
      key={paneviewKey}
      className={cn(paneviewAttachedSurfaceStyleOverrides, coarseHeaderClassName)}
      components={paneviewComponents}
      headerComponents={paneviewHeaderComponents}
      onReady={handleReady}
    />
  );
}

const paneviewComponents = {
  modelPanel: ModelPaneviewPanel,
  layersPanel: ModelLayersPaneviewPanel,
  propertiesPanel: ModelPropertiesPaneviewPanel,
};
const paneviewHeaderComponents = {
  modelHeader: ModelPaneviewHeader,
  layersHeader: ModelLayersPaneviewHeader,
  propertiesHeader: ModelPropertiesPaneviewHeader,
};
