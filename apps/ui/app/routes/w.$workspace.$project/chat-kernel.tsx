import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ActorRefFrom } from 'xstate';
import type { PaneviewApi, PaneviewPanelApi } from 'dockview-react';
import { Paneview } from '@taucad/workbench-panes/paneview/paneview';
import {
  FloatingPanel,
  FloatingPanelContent,
  FloatingPanelContentBody,
  PaneHeader,
} from '#components/ui/floating-panel.js';
import { cn } from '@taucad/ui/utils/cn';
import { SearchInput } from '@taucad/ui/components/search-input';
import { PaneSearchRegion } from '@taucad/ui/components/pane-search';
import {
  PaneviewHeader,
  PaneviewHeaderControls,
  paneviewAttachedBodyClassName,
  paneviewAttachedSurfaceStyleOverrides,
  paneviewHeaderSize,
} from '@taucad/workbench-panes/paneview/paneview-header';
import { useProject } from '#hooks/use-project.js';
import type { cadMachine } from '#machines/cad.machine.js';
import { sortGeometryUnitEntries } from '@taucad/workbench-panes/units/geometry-units';
import { GeometryUnitTiming, GeometryUnitSummary } from '#routes/w.$workspace.$project/chat-kernel-timing.js';
import { actorSessionIdOf } from '@taucad/ui-core/lib/xstate.lib';
import {
  usePaneviewPersistence,
  getInitialPanelOptions,
} from '#routes/w.$workspace.$project/use-chat-interface-state.js';
import { PaneSurface } from '@taucad/workbench-panes/components/pane-surface';
import { HostedUnitPane } from '@taucad/workbench-panes/paneview/hosted-unit';
import { useIsPaneHeaderHosted } from '@taucad/workbench-panes/paneview/pane-header-slots';
import { ProjectWorkbenchPanesHost } from '#routes/w.$workspace.$project/workbench-panes-host.js';

// ---------------------------------------------------------------------------
// Paneview panel body: timing for a single geometry unit
// ---------------------------------------------------------------------------

type KernelPanelParams = {
  entryPath: string;
  cadRef: ActorRefFrom<typeof cadMachine>;
  query: string;
  /** Under a hosted header the unit fills the drawer, with no section card. */
  isHosted?: boolean;
};

function KernelPanelBody({ params }: { readonly params: KernelPanelParams }): React.JSX.Element {
  return (
    <div data-slot='telemetry-unit-surface' className={cn('h-full', !params.isHosted && paneviewAttachedBodyClassName)}>
      <GeometryUnitTiming key={actorSessionIdOf(params.cadRef)} cadRef={params.cadRef} query={params.query} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Paneview panel header: entry path name + summary badge
// ---------------------------------------------------------------------------

function KernelPanelHeader({
  api,
  params,
}: {
  readonly api: PaneviewPanelApi;
  readonly params: KernelPanelParams;
}): React.JSX.Element {
  return (
    <PaneSurface surface='content'>
      <PaneviewHeader api={api} title={params.entryPath}>
        <PaneviewHeaderControls>
          <GeometryUnitSummary cadRef={params.cadRef} />
        </PaneviewHeaderControls>
      </PaneviewHeader>
    </PaneSurface>
  );
}

const paneviewComponents = { kernelPanel: KernelPanelBody };
const paneviewHeaderComponents = { kernelHeader: KernelPanelHeader };

// ---------------------------------------------------------------------------
// Multi-geometry unit Paneview layout
// ---------------------------------------------------------------------------

function KernelPaneview({
  entries,
  mainEntryPath,
  query,
}: {
  readonly entries: Array<[string, ActorRefFrom<typeof cadMachine>]>;
  readonly mainEntryPath: string;
  readonly query: string;
}): React.JSX.Element {
  const { savedState, connectApi } = usePaneviewPersistence('kernelPaneview');
  const paneviewApiRef = useRef<PaneviewApi | undefined>(undefined);

  const sortedEntries = useMemo(() => sortGeometryUnitEntries(entries, mainEntryPath), [entries, mainEntryPath]);

  const paneviewKey = useMemo(() => sortedEntries.map(([file]) => file).join('\0'), [sortedEntries]);

  const handleReady = useCallback(
    (event: { api: PaneviewApi }) => {
      paneviewApiRef.current = event.api;
      connectApi(event.api);

      for (const [entryPath, cadRef] of sortedEntries) {
        const isMain = entryPath === mainEntryPath;
        const initial = getInitialPanelOptions(savedState, entryPath, {
          isExpanded: isMain,
          size: isMain ? 200 : undefined,
        });

        event.api.addPanel({
          id: entryPath,
          title: entryPath,
          component: 'kernelPanel',
          headerComponent: 'kernelHeader',
          headerSize: paneviewHeaderSize,
          isExpanded: initial.isExpanded,
          minimumBodySize: 80,
          size: initial.size,
          params: { entryPath, cadRef, query } satisfies KernelPanelParams,
        });
      }
    },
    [sortedEntries, mainEntryPath, query, savedState, connectApi],
  );

  useEffect(() => {
    const api = paneviewApiRef.current;
    if (!api) {
      return;
    }
    for (const [entryPath, cadRef] of sortedEntries) {
      api.getPanel(entryPath)?.api.updateParameters({ entryPath, cadRef, query });
    }
  }, [query, sortedEntries]);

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

// ---------------------------------------------------------------------------
// Kernel content
// ---------------------------------------------------------------------------

/**
 * No pane source and no person-level setting: the telemetry only needs the host's models, the model on screen and their
 * icons.
 */
const noPaneSources = { usePaneSetting: undefined };

/**
 * One model's telemetry under a hosted header (a phone drawer): the shared hosted-unit pane, the model pill as the
 * title when there are several (Mobile UI Policy, Rule 14).
 *
 * @param props - The models' geometry units, the main entry and the filter.
 * @returns The hosted telemetry.
 */
function HostedKernel({
  entries,
  mainEntryPath,
  query,
}: {
  readonly entries: Array<[string, ActorRefFrom<typeof cadMachine>]>;
  readonly mainEntryPath: string;
  readonly query: string;
}): React.JSX.Element {
  const sortedEntries = useMemo(() => sortGeometryUnitEntries(entries, mainEntryPath), [entries, mainEntryPath]);
  const units = useMemo(
    () => sortedEntries.map(([entryPath]) => ({ entryPath, graphicsRef: undefined })),
    [sortedEntries],
  );
  const cadReferences = useMemo(() => new Map(sortedEntries), [sortedEntries]);
  return (
    <ProjectWorkbenchPanesHost sources={noPaneSources}>
      <HostedUnitPane units={units} description='Choose the model whose telemetry to show.'>
        {({ entryPath }) => {
          const cadRef = cadReferences.get(entryPath)!;
          return <KernelPanelBody key={entryPath} params={{ entryPath, cadRef, query, isHosted: true }} />;
        }}
      </HostedUnitPane>
    </ProjectWorkbenchPanesHost>
  );
}

function TelemetryPaneviewContent({ query }: { readonly query: string }): React.JSX.Element {
  const { geometryUnits, mainEntryPath } = useProject();
  const isHosted = useIsPaneHeaderHosted();
  const entries = useMemo(() => [...geometryUnits.entries()], [geometryUnits]);

  if (entries.length === 0) {
    return <p className='p-4 text-center text-xs text-muted-foreground'>No geometry units.</p>;
  }
  if (isHosted) {
    return <HostedKernel entries={entries} mainEntryPath={mainEntryPath} query={query} />;
  }

  return <KernelPaneview entries={entries} mainEntryPath={mainEntryPath} query={query} />;
}

export function TelemetryPanelContent(): React.JSX.Element {
  const [query, setQuery] = useState('');

  return (
    <PaneSurface>
      <div data-slot='telemetry-panel-body' className='flex size-full min-h-0 flex-col overflow-hidden bg-sidebar'>
        <PaneSearchRegion data-slot='telemetry-filter' className='shrink-0 bg-sidebar px-2 pt-2'>
          <SearchInput
            aria-label='Filter telemetry'
            placeholder='Filter telemetry…'
            value={query}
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
        <div className='min-h-0 flex-1 overflow-hidden'>
          <TelemetryPaneviewContent query={query} />
        </div>
      </div>
    </PaneSurface>
  );
}

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

export const ChatKernel = memo(
  ({
    isExpanded,
    setIsExpanded,
    className,
  }: {
    readonly isExpanded: boolean;
    readonly setIsExpanded: (isExpanded: boolean | ((previous: boolean) => boolean)) => void;
    readonly className?: string;
  }): React.JSX.Element => (
    <FloatingPanel isOpen={isExpanded} side='right' onOpenChange={setIsExpanded}>
      <FloatingPanelContent className={cn('flex h-full flex-col', className)}>
        <PaneHeader title='Telemetry' />

        <FloatingPanelContentBody className='flex-1 overflow-hidden p-0'>
          <TelemetryPanelContent />
        </FloatingPanelContentBody>
      </FloatingPanelContent>
    </FloatingPanel>
  ),
);
