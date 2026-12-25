import { ChevronsDown, Funnel, Settings, Terminal, Trash } from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSelector } from '@xstate/react';
import type { PaneviewApi, PaneviewPanelApi } from 'dockview-react';
import { Paneview } from '@taucad/workbench-panes/paneview/paneview';
import type { VirtuosoHandle } from 'react-virtuoso';
import { Virtuoso } from 'react-virtuoso';
import type { LogEntry, LogLevel, LogOrigin } from '@taucad/types';
import { logLevels } from '@taucad/types/constants';
import { Badge } from '@taucad/ui/components/badge';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@taucad/ui/components/dropdown-menu';
import { PanelEmptyState } from '@taucad/ui/components/panel-empty-state';
import { PaneButton } from '@taucad/workbench-panes/components/pane-button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@taucad/ui/components/tooltip';
import { SearchInput } from '@taucad/ui/components/search-input';
import { PaneSearchRegion } from '@taucad/ui/components/pane-search';
import { HighlightText } from '@taucad/ui/components/highlight-text';
import {
  PaneviewHeader,
  PaneviewHeaderControls,
  paneviewAttachedBodyClassName,
  paneviewAttachedSurfaceStyleOverrides,
  paneviewHeaderSize,
} from '@taucad/workbench-panes/paneview/paneview-header';
import { cookieName } from '@taucad/ui-core/constants/cookie.constants';
import { useCookie } from '#hooks/use-cookie.js';
import { useProject } from '#hooks/use-project.js';
import { sortGeometryUnitEntries } from '@taucad/workbench-panes/units/geometry-units';
import {
  getInitialPanelOptions,
  usePaneviewPersistence,
} from '#routes/w.$workspace.$project/use-chat-interface-state.js';
import { stringToColor } from '@taucad/ui-core/utils/color.utils';
import { cn } from '@taucad/ui/utils/cn';
import { PaneSurface } from '@taucad/workbench-panes/components/pane-surface';
import { useIsPaneHeaderHosted } from '@taucad/workbench-panes/paneview/pane-header-slots';
import { PaneHeaderMenuFill } from '#components/ui/floating-panel.js';
import { HostedUnitPane } from '@taucad/workbench-panes/paneview/hosted-unit';
import { ProjectWorkbenchPanesHost } from '#routes/w.$workspace.$project/workbench-panes-host.js';
import { paneTitle } from '#workbench-records/pane-titles.js';

const defaultLogLevels: Record<LogLevel, boolean> = {
  error: true,
  warn: true,
  info: true,
  debug: false,
  trace: false,
};

const defaultDisplayConfig = {
  showTimestamp: true,
  showComponent: false,
  showData: true,
};

type DisplayConfig = typeof defaultDisplayConfig;
type ConsoleLog = LogEntry & { infoIndex: number };
type ConsolePanelParams = {
  entryPath: string;
  logs: ConsoleLog[];
  totalCount: number;
  query: string;
  displayConfig: DisplayConfig;
  /** Under a hosted header the unit fills the drawer, with no section card. */
  isHosted?: boolean;
};

const getComponentColor = (component: string | undefined): string =>
  component ? stringToColor(component, 0.5) : 'var(--muted-foreground)';

const ComponentBadge = ({ origin, searchTerm }: { readonly origin?: LogOrigin; readonly searchTerm?: string }) => {
  if (!origin?.component) {
    return;
  }

  const backgroundColor = getComponentColor(origin.component);
  return (
    <Badge
      className='rounded-xs px-0.5 py-0 text-xs font-normal'
      variant='outline'
      style={{ borderColor: backgroundColor, backgroundColor }}
    >
      <span className='inline-block whitespace-nowrap'>
        <HighlightText text={origin.component} searchTerm={searchTerm} />
      </span>
    </Badge>
  );
};

const getBadgeColor = (level: LogLevel): string => {
  switch (level) {
    case logLevels.error: {
      return 'bg-feature';
    }
    case logLevels.warn: {
      return 'bg-warning';
    }
    case logLevels.info: {
      return 'bg-information';
    }
    case logLevels.debug: {
      return 'bg-stable';
    }
    case logLevels.trace: {
      return 'bg-muted-foreground';
    }
  }
};

const VerbosityBadge = ({ level }: { readonly level: LogLevel }): React.JSX.Element => (
  <Badge
    className={cn(
      'flex w-12 items-center justify-center p-0 font-mono text-xs font-normal uppercase hover:bg-initial',
      getBadgeColor(level),
    )}
  >
    {level}
  </Badge>
);

const formatTimestamp = (timestamp: number): string =>
  new Date(timestamp).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    fractionalSecondDigits: 3,
  });

const ConsoleLogRow = ({
  log,
  query,
  displayConfig,
}: {
  readonly log: ConsoleLog;
  readonly query: string;
  readonly displayConfig: DisplayConfig;
}): React.JSX.Element => (
  <pre
    data-console-log-row
    className={cn('group/log mx-2 rounded p-1 font-mono text-xs text-wrap', {
      'bg-feature/10 text-foreground hover:bg-feature/20': log.level === logLevels.error,
      'bg-warning/10 text-foreground hover:bg-warning/20': log.level === logLevels.warn,
      'hover:bg-neutral/20': log.level === logLevels.info,
      'bg-neutral/10': log.level === logLevels.info && log.infoIndex % 2 !== 0,
      'bg-stable/10 text-foreground hover:bg-stable/20': log.level === logLevels.debug,
      'text-muted-foreground hover:bg-neutral/20': log.level === logLevels.trace,
    })}
  >
    <span className='sr-only'>{log.level} log: </span>
    <span className='flex flex-wrap items-baseline gap-2'>
      {displayConfig.showTimestamp ? (
        <span className='shrink-0 text-muted-foreground'>
          [<HighlightText text={formatTimestamp(log.timestamp)} searchTerm={query} />]
        </span>
      ) : null}
      {displayConfig.showComponent ? <ComponentBadge origin={log.origin} searchTerm={query} /> : null}
      <span className='mr-auto break-all'>
        <HighlightText text={log.message} searchTerm={query} />
      </span>
    </span>
    {log.data !== undefined && displayConfig.showData ? (
      <span className='block break-all'>
        <HighlightText text={JSON.stringify(log.data, undefined, 2)} searchTerm={query} />
      </span>
    ) : null}
  </pre>
);

const ConsoleLogListFooter = (): React.JSX.Element => (
  <div data-slot='console-scroll-footer' className='h-2' aria-hidden />
);
const virtuosoComponents = { Footer: ConsoleLogListFooter };

const ConsolePanelBody = ({ params }: { readonly params: ConsolePanelParams }): React.JSX.Element => {
  const virtuosoRef = useRef<VirtuosoHandle>(null);
  const [atBottom, setAtBottom] = useState(true);
  const followOutput = useCallback((isAtBottom: boolean): 'smooth' | false => (isAtBottom ? 'smooth' : false), []);
  const renderLog = useCallback(
    (_index: number, log: ConsoleLog) => (
      <ConsoleLogRow log={log} query={params.query} displayConfig={params.displayConfig} />
    ),
    [params.displayConfig, params.query],
  );

  let content: React.ReactNode;
  if (params.logs.length > 0) {
    content = (
      <>
        <Virtuoso
          ref={virtuosoRef}
          role='log'
          aria-label={`Console logs for ${params.entryPath}`}
          data-slot='console-unit-scroller'
          className='size-full scroll-shadows-y [--scroll-fade-end:transparent] [--scroll-fade-size:28px]'
          components={virtuosoComponents}
          data={params.logs}
          initialTopMostItemIndex={{ index: 'LAST', align: 'end' }}
          followOutput={followOutput}
          atBottomStateChange={setAtBottom}
          itemContent={renderLog}
        />
        {atBottom ? null : (
          <PaneButton
            className='absolute right-4 bottom-4 z-10 border border-border bg-card shadow-sm'
            tooltip='Scroll to latest logs'
            aria-label='Scroll to latest logs'
            onClick={() => {
              virtuosoRef.current?.scrollToIndex({ index: 'LAST', align: 'end', behavior: 'smooth' });
            }}
          >
            <ChevronsDown />
          </PaneButton>
        )}
      </>
    );
  } else {
    content = (
      <PanelEmptyState icon={Terminal} title={params.totalCount === 0 ? 'No logs yet.' : 'No matching logs.'} />
    );
  }

  return (
    <div
      data-slot='console-unit-surface'
      className={cn('relative h-full', !params.isHosted && paneviewAttachedBodyClassName)}
    >
      {content}
    </div>
  );
};

const ConsolePanelHeader = ({
  api,
  params,
}: {
  readonly api: PaneviewPanelApi;
  readonly params: ConsolePanelParams;
}): React.JSX.Element => (
  <PaneSurface surface='content'>
    <PaneviewHeader api={api} title={params.entryPath}>
      <PaneviewHeaderControls>
        <span className='px-1 text-xs text-muted-foreground tabular-nums'>({params.logs.length})</span>
      </PaneviewHeaderControls>
    </PaneviewHeader>
  </PaneSurface>
);

const paneviewComponents = { consolePanel: ConsolePanelBody };
const paneviewHeaderComponents = { consoleHeader: ConsolePanelHeader };

const ConsolePaneview = ({
  entryPaths,
  mainEntryPath,
  projections,
  query,
  displayConfig,
}: {
  readonly entryPaths: string[];
  readonly mainEntryPath: string;
  readonly projections: Map<string, { logs: ConsoleLog[]; totalCount: number }>;
  readonly query: string;
  readonly displayConfig: DisplayConfig;
}): React.JSX.Element => {
  const { savedState, connectApi } = usePaneviewPersistence('consolePaneview');
  const paneviewApiRef = useRef<PaneviewApi | undefined>(undefined);
  const paneviewKey = entryPaths.join('\0');

  const getPanelParams = useCallback(
    (entryPath: string): ConsolePanelParams => {
      const projection = projections.get(entryPath);
      return {
        entryPath,
        logs: projection?.logs ?? [],
        totalCount: projection?.totalCount ?? 0,
        query,
        displayConfig,
      };
    },
    [displayConfig, projections, query],
  );

  const handleReady = useCallback(
    (event: { api: PaneviewApi }) => {
      paneviewApiRef.current = event.api;
      connectApi(event.api);

      for (const entryPath of entryPaths) {
        const isMain = entryPath === mainEntryPath;
        const initial = getInitialPanelOptions(savedState, entryPath, {
          isExpanded: isMain,
          size: isMain ? 200 : undefined,
        });
        event.api.addPanel({
          id: entryPath,
          title: entryPath,
          component: 'consolePanel',
          headerComponent: 'consoleHeader',
          headerSize: paneviewHeaderSize,
          isExpanded: initial.isExpanded,
          minimumBodySize: 80,
          size: initial.size,
          params: getPanelParams(entryPath),
        });
      }
    },
    [connectApi, entryPaths, getPanelParams, mainEntryPath, savedState],
  );

  useEffect(() => {
    const api = paneviewApiRef.current;
    if (!api) {
      return;
    }
    for (const entryPath of entryPaths) {
      api.getPanel(entryPath)?.api.updateParameters(getPanelParams(entryPath));
    }
  }, [entryPaths, getPanelParams]);

  return (
    <Paneview
      key={paneviewKey}
      className={paneviewAttachedSurfaceStyleOverrides}
      components={paneviewComponents}
      headerComponents={paneviewHeaderComponents}
      onReady={handleReady}
    />
  );
};

/**
 * No pane source and no person-level setting: the logs only need the host's models, the model on screen and their
 * icons.
 */
const noPaneSources = { usePaneSetting: undefined };

type ConsoleUnitsProperties = {
  readonly entryPaths: string[];
  readonly mainEntryPath: string;
  readonly projections: Map<string, { logs: ConsoleLog[]; totalCount: number }>;
  readonly query: string;
  readonly displayConfig: DisplayConfig;
};

/**
 * The models' logs: under a hosted header (a phone drawer) the shared hosted-unit pane with one model's logs filling
 * the drawer and the model pill as the title (Mobile UI Policy, Rule 14); elsewhere a section per model.
 *
 * @param properties - The models, the main one, their filtered logs and the display options.
 * @returns The logs.
 */
function ConsoleUnits(properties: ConsoleUnitsProperties): React.JSX.Element {
  const isHosted = useIsPaneHeaderHosted();
  if (isHosted) {
    return <HostedConsole {...properties} />;
  }
  return <ConsolePaneview {...properties} />;
}

/**
 * One model's logs under a hosted header.
 *
 * @param props - The models, their filtered logs and the display options.
 * @returns The hosted logs.
 */
function HostedConsole({ entryPaths, projections, query, displayConfig }: ConsoleUnitsProperties): React.JSX.Element {
  const units = useMemo(() => entryPaths.map((entryPath) => ({ entryPath, graphicsRef: undefined })), [entryPaths]);
  return (
    <ProjectWorkbenchPanesHost sources={noPaneSources}>
      <HostedUnitPane units={units} description='Choose the model whose logs to show.'>
        {({ entryPath }) => (
          <div data-slot='console-hosted-unit' className='size-full min-h-0'>
            <ConsolePanelBody
              params={{
                entryPath,
                logs: projections.get(entryPath)?.logs ?? [],
                totalCount: projections.get(entryPath)?.totalCount ?? 0,
                query,
                displayConfig,
                isHosted: true,
              }}
            />
          </div>
        )}
      </HostedUnitPane>
    </ProjectWorkbenchPanesHost>
  );
}

export const ChatConsole = memo(function ChatConsole(): React.JSX.Element {
  const { geometryUnits, logRef, mainEntryPath } = useProject();
  const [query, setQuery] = useState('');
  const [enabledLevels, setEnabledLevels] = useCookie(cookieName.consoleLogLevel, defaultLogLevels);
  const [displayConfig, setDisplayConfig] = useCookie(cookieName.consoleDisplayConfig, defaultDisplayConfig);
  const [, allLogs] = useSelector(
    logRef,
    (state) => [state.context.logVersion, state.context.logBuffer.toArray()] as const,
    (previous, next) => previous[0] === next[0],
  );
  const entries = useMemo(() => [...geometryUnits.entries()], [geometryUnits]);
  const entryPaths = useMemo(
    () => sortGeometryUnitEntries(entries, mainEntryPath).map(([entryPath]) => entryPath),
    [entries, mainEntryPath],
  );
  const projections = useMemo(() => {
    const result = new Map<string, { logs: ConsoleLog[]; totalCount: number }>(
      entryPaths.map((entryPath) => [entryPath, { logs: [], totalCount: 0 }]),
    );
    const normalizedQuery = query.toLowerCase();

    for (const log of allLogs) {
      const projection = log.origin?.file ? result.get(log.origin.file) : undefined;
      if (!projection) {
        continue;
      }
      projection.totalCount += 1;
      const matchesQuery =
        normalizedQuery.length === 0 ||
        log.message.toLowerCase().includes(normalizedQuery) ||
        (log.origin?.component?.toLowerCase().includes(normalizedQuery) ?? false);
      if (enabledLevels[log.level] && matchesQuery) {
        projection.logs.push({ ...log, infoIndex: 0 });
      }
    }

    for (const projection of result.values()) {
      projection.logs.reverse();
      for (const [index, log] of projection.logs.entries()) {
        log.infoIndex = index;
      }
    }
    return result;
  }, [allLogs, enabledLevels, entryPaths, query]);
  /* In a phone drawer the header hosts the log actions: they fold behind its ⋯ and the search field behind its filter
     toggle, so no toolbar sits under the header (Mobile UI Policy, Rule 6a). The desktop pane keeps its row. */
  const isHeaderHosted = useIsPaneHeaderHosted();
  const displayName = (key: keyof DisplayConfig): string =>
    key.replaceAll(/([A-Z])/g, ' $1').replace(/^./, (value) => value.toUpperCase());
  const levelItems = Object.values(logLevels).map((level) => (
    <DropdownMenuCheckboxItem
      key={level}
      checked={enabledLevels[level]}
      onSelect={(event) => {
        event.preventDefault();
      }}
      onCheckedChange={(checked) => {
        setEnabledLevels((previous) => ({ ...previous, [level]: checked }));
      }}
    >
      <VerbosityBadge level={level} />
    </DropdownMenuCheckboxItem>
  ));
  const displayItems = (Object.keys(defaultDisplayConfig) as Array<keyof DisplayConfig>).map((key) => (
    <DropdownMenuCheckboxItem
      key={key}
      checked={displayConfig[key]}
      onSelect={(event) => {
        event.preventDefault();
      }}
      onCheckedChange={(checked) => {
        setDisplayConfig((previous) => ({ ...previous, [key]: checked }));
      }}
    >
      {displayName(key)}
    </DropdownMenuCheckboxItem>
  ));
  const clearLogs = (): void => {
    logRef.send({ type: 'clearLogs' });
  };
  const searchInput = (
    <SearchInput
      aria-label='Filter logs'
      autoComplete='off'
      fieldSize='dense'
      className='min-w-0 flex-1'
      placeholder='Filter logs…'
      value={query}
      onChange={(event) => {
        setQuery(event.target.value);
      }}
      onClear={() => {
        setQuery('');
      }}
    />
  );

  return (
    <PaneSurface>
      <div data-slot='console-panel-body' className='flex size-full min-h-0 flex-col overflow-hidden bg-sidebar'>
        {isHeaderHosted ? (
          <>
            <PaneHeaderMenuFill title={paneTitle('console')}>
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                  <Funnel />
                  <span>Log levels</span>
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent>{levelItems}</DropdownMenuSubContent>
              </DropdownMenuSub>
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                  <Settings />
                  <span>Display options</span>
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent>{displayItems}</DropdownMenuSubContent>
              </DropdownMenuSub>
              <DropdownMenuItem disabled={allLogs.length === 0} onSelect={clearLogs}>
                <Trash />
                <span>Clear logs</span>
              </DropdownMenuItem>
            </PaneHeaderMenuFill>
            <PaneSearchRegion data-slot='console-filter' className='flex shrink-0 bg-sidebar px-2 pt-2'>
              {searchInput}
            </PaneSearchRegion>
          </>
        ) : (
          <div
            data-slot='console-filter'
            className='flex shrink-0 items-center justify-end gap-1 bg-sidebar px-2 pt-2 text-muted-foreground'
          >
            <PaneSearchRegion className='min-w-0 flex-1'>{searchInput}</PaneSearchRegion>

            <DropdownMenu modal={false}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <DropdownMenuTrigger asChild>
                    <PaneButton aria-label='Filter by log level'>
                      <Funnel />
                    </PaneButton>
                  </DropdownMenuTrigger>
                </TooltipTrigger>
                <TooltipContent>Filter by log level</TooltipContent>
              </Tooltip>
              <DropdownMenuContent align='end'>
                <DropdownMenuLabel>Log Levels</DropdownMenuLabel>
                <DropdownMenuSeparator />
                {levelItems}
              </DropdownMenuContent>
            </DropdownMenu>

            <DropdownMenu modal={false}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <DropdownMenuTrigger asChild>
                    <PaneButton aria-label='Console settings'>
                      <Settings />
                    </PaneButton>
                  </DropdownMenuTrigger>
                </TooltipTrigger>
                <TooltipContent>Console settings</TooltipContent>
              </Tooltip>
              <DropdownMenuContent align='end' className='w-56'>
                <DropdownMenuLabel>Display Options</DropdownMenuLabel>
                <DropdownMenuSeparator />
                {displayItems}
              </DropdownMenuContent>
            </DropdownMenu>

            <PaneButton
              tooltip='Clear logs'
              aria-label='Clear logs'
              disabled={allLogs.length === 0}
              onClick={clearLogs}
            >
              <Trash />
            </PaneButton>
          </div>
        )}

        <div className='min-h-0 flex-1 overflow-hidden'>
          {entryPaths.length === 0 ? (
            <div className='size-full p-2'>
              <PanelEmptyState icon={Terminal} title='No geometry units.' className='rounded-xl border bg-card' />
            </div>
          ) : (
            <ConsoleUnits
              entryPaths={entryPaths}
              mainEntryPath={mainEntryPath}
              projections={projections}
              query={query}
              displayConfig={displayConfig}
            />
          )}
        </div>
      </div>
    </PaneSurface>
  );
});
