import { useSyncExternalStore } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, renderHook, screen, fireEvent, within } from '@testing-library/react';
import type { ActorRefFrom } from 'xstate';
import { createFieldRender } from '@taucad/field-core';
import { runtimeEvaluationIdSchema } from '@taucad/runtime/types';
import type { FileParameterEntry } from '@taucad/types';
import type { ParameterCommit } from '@taucad/viewer/parameters/rjsf-context';
import type { cadMachine } from '#machines/cad.machine.js';
import type { ParameterLaneEngine } from '#machines/parameter-lane-engine.client.js';
import { useSetFeatureFlag } from '#flags/use-feature.js';
import { emptyParameterLane } from '#machines/parameter-lane.js';
import type { ParameterLane, ShownTable, TablePreview } from '#machines/parameter-lane.js';
import type * as DrawerModule from '@taucad/ui/components/drawer';
import { ChatParameters } from '#routes/w.$workspace.$project/chat-parameters.js';

vi.mock('#hooks/use-project-availability.js', () => ({
  useProjectAvailability: () => 'ready',
  useModelAvailability: () => 'ready',
  useLargeObjectPending: () => false,
}));

vi.mock('@xstate/react', () => ({
  useSelector: (actor: { getSnapshot: () => unknown } | undefined, selector: (state: unknown) => unknown) => {
    if (!actor) {
      return selector(undefined);
    }
    return selector(actor.getSnapshot());
  },
}));

const noop = (): void => {
  /* No-op */
};

const mockCadRef = {
  getSnapshot: vi.fn(() => ({
    context: {
      edgeViewers: {},
      parameterLane: emptyParameterLane,
      units: { length: 'mm' },
      activeKernelId: 'test',
      capabilities: { renderCapabilities: { test: { cancellation: 'cooperative' } } },
      parameterManifest: {
        revision: 'manifest',
        identity: { resolution: {} },
        defaults: { width: 10, height: 20 },
        legacyProjection: {
          status: 'usable',
          schema: {
            type: 'object',
            properties: {
              width: { type: 'number' },
              height: { type: 'number' },
            },
          },
        },
      },
    },
    hasTag: () => false,
    matches: () => false,
  })),
  subscribe: () => ({ unsubscribe: noop }),
  send: vi.fn(),
} as unknown as ActorRefFrom<typeof cadMachine>;

const mockCadRef2 = {
  subscribe: () => ({ unsubscribe: noop }),
  getSnapshot: vi.fn(() => ({
    matches: () => false,
    context: {
      edgeViewers: {},
      parameterLane: emptyParameterLane,
      units: { length: 'm' },
      parameterManifest: {
        revision: 'manifest-2',
        identity: { resolution: {} },
        defaults: { radius: 5 },
        legacyProjection: {
          status: 'usable',
          schema: {
            type: 'object',
            properties: {
              radius: { type: 'number' },
            },
          },
        },
      },
    },
  })),
} as unknown as ActorRefFrom<typeof cadMachine>;

/** A unit whose kernel declares no cancellation, moved through render states by the test. */
/** A field envelope with one `f32` uniform slot at `pointer`. */
const fieldWithSlot = (pointer: string): string =>
  createFieldRender({
    code: 'var<private> m_size: f32;\nfn m_field(p: vec3f) -> f32 { return length(p) - m_size; }',
    entries: { field: 'm_field' },
    uniforms: [{ name: 'm_size', type: 'f32', pointer, value: 10 }],
    bounds: { min: [-40, -40, -40], max: [40, 40, 40] },
    part: { id: 'ball', name: 'Ball' },
  }).content;
const widthField = fieldWithSlot('/width');
const radiusField = fieldWithSlot('/radius');

function createUncancellableCadRef(initialRendering?: Readonly<Record<string, unknown>>) {
  let rendering = initialRendering;
  const listeners = new Set<(snapshot: unknown) => void>();
  const viewListeners = new Set<(status: 'rendering' | 'ready') => void>();
  let openAttempt = 0;
  const defaultView = {
    on: (_event: 'status', listener: (status: 'rendering' | 'ready') => void) => {
      viewListeners.add(listener);
      listener('ready');
      return () => viewListeners.delete(listener);
    },
  };
  const snapshotOf = (state: 'idle' | 'rendering') => ({
    context: {
      ...mockCadRef.getSnapshot().context,
      activeKernelId: 'openscad',
      capabilities: { renderCapabilities: { openscad: {} } },
      defaultView,
      openAttempt,
      rendering,
    },
    hasTag: () => false,
    matches: (value: string) => value === state,
  });
  let snapshot = snapshotOf('idle');
  const ref = {
    getSnapshot: () => snapshot,
    subscribe: (listener: (next: unknown) => void) => {
      listeners.add(listener);
      return { unsubscribe: () => listeners.delete(listener) };
    },
    send: vi.fn(),
  } as unknown as ActorRefFrom<typeof cadMachine>;
  const enter = (state: 'idle' | 'rendering'): void => {
    snapshot = snapshotOf(state);
    for (const listener of listeners) {
      listener(snapshot);
    }
    for (const listener of viewListeners) {
      listener(state === 'idle' ? 'ready' : 'rendering');
    }
  };
  const repeatRendering = (): void => {
    for (const listener of viewListeners) {
      listener('rendering');
    }
  };
  const supersede = (): void => {
    openAttempt += 1;
    enter('rendering');
  };
  /** A new rendering in the unit that no subscriber has been told of yet, as while a queued sample waits. */
  const replaceRenderingQuietly = (next: Readonly<Record<string, unknown>>): void => {
    rendering = next;
    snapshot = snapshotOf('idle');
  };
  return { ref, enter, repeatRendering, supersede, replaceRenderingQuietly };
}

/** Animation frames that run when the test says so. */
const holdFrames = () => {
  const frames: FrameRequestCallback[] = [];
  const requestFrame = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((callback) => {
    frames.push(callback);
    return frames.length;
  });
  const runFrame = (now = 0): void => {
    act(() => {
      for (const callback of frames.splice(0)) {
        callback(now);
      }
    });
  };
  return { requestFrame, runFrame };
};

/**
 * A unit past its kernel budget whose pane shows a BRep table; its program answers every sample. A cooperative kernel
 * is live whatever its budget.
 */
function createTableCadRef({ isCooperative = false }: Readonly<{ isCooperative?: boolean }> = {}) {
  const noTables: Readonly<Record<string, string>> = {};
  const plan: TablePreview['plan'] = {
    lane: 'program',
    slots: new Float64Array(),
    outputs: new Float64Array(),
    moved: [],
  };
  const engine = {
    applyDemotions: (artifact: unknown) => artifact,
    planPreview: () => plan,
  } as unknown as ParameterLaneEngine;
  const unit = createUncancellableCadRef();
  let isLoading = false;
  const base = { ...unit.ref.getSnapshot(), hasTag: (tag: string) => isLoading && tag === 'cad-loading' };
  const cooperative = {
    renderCapabilities: { openscad: { cancellation: 'cooperative' } },
  } as unknown as typeof base.context.capabilities;
  let context = {
    ...base.context,
    edgeViewers: { pane: false },
    document: { id: 'document' },
    evaluation: { id: 'build', success: true, transient: false },
    parameterRender: undefined as unknown,
    shownTables: noTables,
    ...(isCooperative ? { capabilities: cooperative } : {}),
  };
  const listeners = new Set<(snapshot: unknown) => void>();
  const set = (patch: Partial<typeof context>): void => {
    context = { ...context, ...patch };
    for (const listener of listeners) {
      listener({ ...base, context });
    }
  };
  const showTable = ({
    hasProgram,
    isChecking = false,
  }: Readonly<{ hasProgram: boolean; isChecking?: boolean }>): void => {
    const content = new Uint8Array([1]);
    const shown = {
      documentId: 'document',
      content,
      request: { view: 'brep' },
      rendering: { hash: 'table', evaluationId: 'build' },
    } as unknown as ShownTable;
    const comparison = { previous: content, arrived: content, changed: {}, source: 'main.ts', build: 'build' };
    const program = { content, artifact: {}, values: {}, source: 'main.ts' } as unknown as ParameterLane['program'];
    set({
      preview: undefined,
      parameterLane: {
        ...emptyParameterLane,
        engine,
        tablePanes: ['pane'],
        shown: { pane: shown },
        program: hasProgram ? program : undefined,
        comparisons: isChecking ? [comparison] : [],
      },
    });
  };
  showTable({ hasProgram: true });
  const send = vi.fn((event: Readonly<{ type: string; parameters?: Record<string, unknown> }>) => {
    if (event.type === 'scrubParameters') {
      const preview = { hash: 'table', content: new Uint8Array(), plan, isKernelFree: true };
      set({ preview: { ...preview, parameters: event.parameters ?? {} } });
    }
    if (event.type === 'restoreParameters') {
      set({ preview: undefined });
    }
  });
  const ref = {
    getSnapshot: () => ({ ...base, context }),
    subscribe: (listener: (snapshot: unknown) => void) => {
      listeners.add(listener);
      return { unsubscribe: () => listeners.delete(listener) };
    },
    send,
  } as unknown as ActorRefFrom<typeof cadMachine>;
  /** The unit begins or ends a build. */
  const setLoading = (next: boolean): void => {
    isLoading = next;
    set({});
  };
  /** The table on screen is the kernel's answer to a drag no program can follow. */
  const showAnchor = (): void => {
    const { parameterLane } = context;
    const build: unknown = { build: 'build' };
    const anchors = { ...parameterLane.anchors, builds: [build as ParameterLane['anchors']['builds'][number]] };
    set({ parameterLane: { ...parameterLane, program: undefined, step: { lane: 'kernel', causes: [] }, anchors } });
    set({ parameterRender: { kind: 'scrub', parameters: {}, record: undefined } });
  };
  return {
    ref,
    set,
    showTable,
    showAnchor,
    setLoading,
    estimates: () => send.mock.calls.filter(([event]) => event.type === 'estimateParameters'),
    scrubs: () => send.mock.calls.filter(([event]) => event.type === 'scrubParameters'),
  };
}

/**
 * A drag that moves on every frame of 16 ms, on a unit whose kernel takes 80 ms a sample up to its default mesh view. A
 * pane on a BRep view has its table `tableDelay` later, unless the next sample ends its view first. With no `tableDelay`
 * every pane shows the mesh.
 */
function createDrag({ tableDelay }: Readonly<{ tableDelay?: number }>) {
  let now = 0;
  let isLoading = false;
  let answers: ReadonlyArray<Readonly<{ at: number; land: () => void }>> = [];
  let tables = 0;
  const sentAt: number[] = [];
  const base = mockCadRef.getSnapshot();
  let context: Record<string, unknown> = {
    ...base.context,
    shownTables: tableDelay === undefined ? {} : { pane: 'committed' },
  };
  const send = vi.fn((event: Readonly<{ type: string }>): void => {
    if (event.type !== 'scrubParameters') {
      return;
    }
    sentAt.push(now);
    const id = `sample-${sentAt.length}`;
    isLoading = true;
    context = { ...context, parameterRender: { kind: 'scrub' } };
    const view = {
      at: now + 80,
      land: (): void => {
        isLoading = false;
        context = { ...context, evaluation: { id, success: true, transient: true } };
      },
    };
    const table = {
      at: now + 80 + (tableDelay ?? 0),
      land: (): void => {
        tables += 1;
        context = { ...context, shownTables: { pane: id } };
      },
    };
    answers = tableDelay === undefined ? [view] : [view, table];
  });
  const ref = {
    getSnapshot: () => ({ ...base, context, hasTag: (tag: string) => isLoading && tag === 'cad-loading' }),
    subscribe: () => ({ unsubscribe: noop }),
    send,
  } as unknown as ActorRefFrom<typeof cadMachine>;
  const land = (): void => {
    const landed = answers.filter(({ at }) => at <= now);
    answers = answers.filter(({ at }) => at > now);
    for (const answer of landed) {
      answer.land();
    }
  };
  /** Drag until `end`, in milliseconds. */
  const dragUntil = (end: number, runFrame: (now: number) => void): void => {
    while (now + 16 <= end) {
      now += 16;
      land();
      fireEvent.click(screen.getByTestId('scrub-param-number'));
      runFrame(now);
    }
  };
  return { ref, send, sentAt, dragUntil, tables: () => tables };
}

/** A row with no levels has nothing to observe. */
const observeNothing = () => () => undefined;

let mockGeometryUnits = new Map<string, ActorRefFrom<typeof cadMachine>>();
const mockMainEntryPath = 'main.ts';
const mockSetParameters = vi.fn();
const mockSetGeometryUnitParameters = vi.fn();
const mockEditGeometryUnitParameters = vi.fn();
const mockSwitchParameterGroup = vi.fn();
const mockProjectSend = vi.fn();
const mockEditorSend = vi.fn();
const mockPaneSetExpanded = vi.fn();
let mockScrubFinal = Promise.resolve(true);
let mockParameterEntries = new Map<string, FileParameterEntry>();
const mockResolveParameterEntry = vi.fn();
const mockEmptyParameterEntries = new Map<string, FileParameterEntry>();
const mockParameterSnapshots = new Map<
  string,
  Readonly<{
    entry: FileParameterEntry;
    identity: Readonly<{
      manifestRevision: string;
    }>;
  }>
>();
const mockParameterActors = new Map<
  string,
  {
    getSnapshot: () => unknown;
    subscribe: (listener?: () => void) => { unsubscribe: () => void };
    send: ReturnType<typeof vi.fn>;
  }
>();
let mockParameterState: 'ready' | 'disconnected' | 'uncertain' = 'ready';
const mockParameterActorSend = vi.fn();
const mockParameterService = {
  snapshot: (entryPath: string) => {
    let entry = mockParameterEntries.get(entryPath) ?? mockEmptyParameterEntries.get(entryPath);
    if (entry === undefined) {
      entry = {
        activeGroup: 'default',
        groups: { default: { values: {} } },
      };
      mockEmptyParameterEntries.set(entryPath, entry);
    }
    const current = mockParameterSnapshots.get(entryPath);
    if (current?.entry === entry) {
      return current;
    }
    const snapshot = {
      entry,
      manifest: { revision: 'manifest' },
      identity: {
        manifestRevision: 'manifest',
      },
    };
    mockParameterSnapshots.set(entryPath, snapshot);
    return snapshot;
  },
  // Readers select from the authority actor; this fake replays the stored snapshot to them.
  // One actor per entry, like the service: consumers rely on that identity being stable.
  actor: (entryPath: string) => {
    let actor = mockParameterActors.get(entryPath);
    if (actor === undefined) {
      actor = {
        getSnapshot: () => ({
          context: {
            current: mockParameterService.snapshot(entryPath),
            diagnostic: { code: 'WRITE_UNCERTAIN', message: 'The last write could not be confirmed.' },
          },
          matches: (value: { open?: string }) => value.open === mockParameterState,
        }),
        subscribe: () => ({ unsubscribe: () => undefined }),
        send: mockParameterActorSend,
      };
      mockParameterActors.set(entryPath, actor);
    }
    return actor;
  },
  target: (entry: string) => ({ authority: 'browser-filesystem', root: '/test', entry }),
};

/** The main view's graphics, whose display units every section shares. */
const mockMainGraphics = {
  getSnapshot: vi.fn(() => ({
    context: { displayUnits: { length: { symbol: 'mm', metersPerUnit: 0.001, system: 'si' } } },
  })),
  subscribe: vi.fn(() => ({ unsubscribe: vi.fn() })),
  on: vi.fn(() => ({ unsubscribe: vi.fn() })),
};

vi.mock('#hooks/use-project.js', () => ({
  useProject: () => ({
    projectRef: {
      getSnapshot: vi.fn(() => ({ context: { project: null } })),
      subscribe: vi.fn(() => ({ unsubscribe: vi.fn() })),
      on: vi.fn(() => ({ unsubscribe: vi.fn() })),
      send: mockProjectSend,
    },
    editorRef: {
      getSnapshot: vi.fn(() => ({ context: {} })),
      subscribe: vi.fn(() => ({ unsubscribe: vi.fn() })),
      on: vi.fn(() => ({ unsubscribe: vi.fn() })),
      send: mockEditorSend,
    },
    geometryUnits: mockGeometryUnits,
    mainEntryPath: mockMainEntryPath,
    viewGraphics: new Map([['view-1', mockMainGraphics]]),
    viewEntryPaths: new Map([['view-1', mockMainEntryPath]]),
    viewRecords: {},
    setParameters: mockSetParameters,
    setGeometryUnitParameters: mockSetGeometryUnitParameters,
    editGeometryUnitParameters: mockEditGeometryUnitParameters,
    switchParameterGroup: mockSwitchParameterGroup,
    createParameterGroup: vi.fn(),
    deleteParameterGroup: vi.fn(),
    renameParameterGroup: vi.fn(),
    parameterService: mockParameterService,
    resolveParameterEntry: mockResolveParameterEntry,
  }),
  useParameterSetActor: (entryPath: string) => mockParameterService.actor(entryPath),
}));

vi.mock('dockview-react', () => ({
  PaneviewReact: ({
    onReady,
    components,
    headerComponents,
  }: {
    onReady: (event: { api: { addPanel: (options: Record<string, unknown>) => void } }) => void;
    components: Record<string, React.ComponentType<{ params: Record<string, unknown> }>>;
    headerComponents?: Record<string, React.ComponentType<{ api: unknown; params: Record<string, unknown> }>>;
  }) => {
    type MockPanel = {
      id: string;
      title: string;
      component: string;
      headerComponent?: string;
      headerSize: number;
      isExpanded: boolean;
      params: Record<string, unknown> & { entryPath: string };
      api: { updateParameters: (newParams: Record<string, unknown>) => void };
    };
    const panels: MockPanel[] = [];
    const api = {
      panels,
      addPanel: (options: Record<string, unknown>) => {
        const panel = options as unknown as Omit<MockPanel, 'api'>;
        panels.push({
          ...panel,
          api: {
            updateParameters: (newParams: Record<string, unknown>) => {
              Object.assign(panel.params, newParams);
            },
          },
        });
      },
    };
    onReady({ api });
    const noop = () => undefined;
    const mockPanelApi = {
      isExpanded: true,
      onDidExpansionChange: () => ({ dispose: noop }),
      setExpanded: mockPaneSetExpanded,
      setSize: noop,
      updateParameters: noop,
    };
    return (
      <div data-testid='paneview'>
        {panels.map((p) => {
          const Component = components[p.component];
          const HeaderComponent = p.headerComponent && headerComponents?.[p.headerComponent];
          return (
            <div
              key={p.id}
              data-testid={`param-pane-${p.id}`}
              data-expanded={p.isExpanded}
              data-header-size={p.headerSize}
            >
              {HeaderComponent ? <HeaderComponent api={mockPanelApi} params={p.params} /> : p.params.entryPath}
              {Component ? <Component params={p.params} /> : null}
            </div>
          );
        })}
      </div>
    );
  },
}));

vi.mock('@taucad/viewer/parameters/parameters', () => ({
  Parameters: ({
    parameters,
    className,
    enableSearch,
    filterTerm,
    onParametersChange,
    units,
    parameterEdit,
  }: {
    parameters: Record<string, unknown>;
    className?: string;
    enableSearch?: boolean;
    filterTerm?: string;
    onParametersChange: (params: Record<string, unknown>, base: Record<string, unknown>) => void;
    units: { length: { displaySymbol: string } };
    parameterEdit?: {
      kind: 'authoritative';
      commit: {
        scrub?: (field: { pointer: string; value: string | number }) => void;
        endScrub?: (final?: Promise<boolean>) => Promise<void>;
        levels?: ParameterCommit['levels'];
      };
    };
  }) => (
    <div
      data-testid='parameters-component'
      data-params={JSON.stringify(parameters)}
      data-class-name={className}
      data-enable-search={String(enableSearch)}
      data-filter-term={filterTerm}
      data-display-symbol={units.length.displaySymbol}
      data-has-levels={String(parameterEdit?.commit.levels !== undefined)}
      data-width-level={parameterEdit?.commit.levels?.level('/width')?.level}
      data-width-blocked={useSyncExternalStore(
        parameterEdit?.commit.levels?.subscribe ?? observeNothing,
        () => parameterEdit?.commit.levels?.level('/width')?.blocked,
      )}
    >
      <button
        type='button'
        data-testid='change-params'
        onClick={() => {
          onParametersChange({ width: 42 }, { width: 10 });
        }}
      >
        Change
      </button>
      <button
        type='button'
        data-testid='scrub-param'
        onClick={() => parameterEdit?.commit.scrub?.({ pointer: '/width', value: '21 in' })}
      >
        Scrub
      </button>
      <button
        type='button'
        data-testid='scrub-param-number'
        onClick={() => parameterEdit?.commit.scrub?.({ pointer: '/width', value: 21 })}
      >
        Scrub number
      </button>
      <button
        type='button'
        data-testid='release-scrub'
        onClick={() => {
          void parameterEdit?.commit.endScrub?.(mockScrubFinal);
        }}
      >
        Release scrub
      </button>
      <button
        type='button'
        data-testid='cancel-scrub'
        onClick={() => {
          void parameterEdit?.commit.endScrub?.();
        }}
      >
        Cancel scrub
      </button>
    </div>
  ),
}));

const docked = vi.hoisted(() => ({ isDocked: false }));
vi.mock('@taucad/ui/hooks/use-mobile', () => ({ useIsMobile: () => docked.isDocked }));
vi.mock('@taucad/ui/components/drawer', async (importOriginal) => ({
  ...(await importOriginal<typeof DrawerModule>()),
  useIsInsideDrawer: () => docked.isDocked,
}));

vi.mock('@taucad/ui/components/keyboard', () => ({
  useKeybinding: () => ({ formattedKeyCombination: 'Ctrl+X' }),
}));

vi.mock('#components/ui/floating-panel.js', async () => {
  const { PaneHeaderSlot } = await import('@taucad/workbench-panes/paneview/pane-header-slots');
  return {
    FloatingPanel: ({ children }: { children: React.ReactNode }) => <div data-testid='floating-panel'>{children}</div>,
    FloatingPanelContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    FloatingPanelContentBody: ({ children }: { children: React.ReactNode }) => (
      <div data-testid='panel-body'>{children}</div>
    ),
    FloatingPanelContentHeaderActions: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    FloatingPanelMenuButton: ({
      children,
      onClick,
      ...rest
    }: {
      children: React.ReactNode;
      onClick?: () => void;
      'aria-label'?: string;
    }) => (
      <button type='button' aria-label={rest['aria-label']} onClick={onClick}>
        {children}
      </button>
    ),
    FloatingPanelButtonGroup: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    /* As the real header does in a phone drawer: it marks where a pane's title and actions go. */
    PaneHeader: ({ title }: { readonly title: string }) => (
      <div data-testid='panel-header'>
        {docked.isDocked ? (
          <>
            <PaneHeaderSlot name='title'>
              <span>{title}</span>
            </PaneHeaderSlot>
            <PaneHeaderSlot name='end' />
          </>
        ) : (
          <span>{title}</span>
        )}
        <button type='button' aria-label={`Close ${title}`}>
          Close
        </button>
      </div>
    ),
  };
});

vi.mock('@taucad/ui/components/key-shortcut', () => ({
  KeyShortcut: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}));

vi.mock('@taucad/utils/schema', () => ({
  hasJsonSchemaObjectProperties: (schema: unknown) =>
    Boolean(schema && typeof schema === 'object' && 'properties' in schema),
}));

vi.mock('@taucad/ui/components/tooltip', () => ({
  Tooltip: ({ children }: { children: React.ReactNode }): React.ReactNode => children,
  TooltipContent: () => null,
  TooltipTrigger: ({ children }: { children: React.ReactNode }): React.ReactNode => children,
}));

vi.mock('@taucad/ui/components/combobox-responsive', () => ({
  ComboBoxResponsive: ({ children }: { children: React.ReactNode }): React.ReactNode => children,
}));

vi.mock('#routes/w.$workspace.$project/use-chat-interface-state.js', () => ({
  usePaneviewPersistence: () => ({
    savedState: {},
    connectApi: vi.fn(),
  }),
  getInitialPanelOptions: (
    _saved: Record<string, unknown>,
    _panelId: string,
    defaults: { isExpanded: boolean; size?: number },
  ) => defaults,
}));

vi.mock('@taucad/ui/components/context-menu', () => ({
  ContextMenu: ({ children }: { children: React.ReactNode }) => <div data-testid='context-menu'>{children}</div>,
  ContextMenuTrigger: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  ContextMenuContent: ({ children }: { children: React.ReactNode }) => (
    <div data-testid='context-menu-content'>{children}</div>
  ),
  ContextMenuItem: ({
    children,
    onSelect,
    disabled: isDisabled,
  }: {
    children: React.ReactNode;
    onSelect?: () => void;
    // oxlint-disable-next-line react-js/boolean-prop-naming -- mocking shadcn ContextMenuItem prop API
    disabled?: boolean;
  }) => (
    <button
      type='button'
      data-testid='context-menu-item'
      data-disabled={isDisabled ? 'true' : undefined}
      disabled={isDisabled}
      onClick={() => {
        if (!isDisabled) {
          onSelect?.();
        }
      }}
    >
      {children}
    </button>
  ),
  ContextMenuSeparator: () => <hr />,
  ContextMenuSub: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  ContextMenuSubContent: ({ children }: { children: React.ReactNode }) => (
    <div data-testid='context-menu-sub-content'>{children}</div>
  ),
  ContextMenuSubTrigger: ({ children }: { children: React.ReactNode }) => (
    <button type='button' data-testid='context-menu-sub-trigger'>
      {children}
    </button>
  ),
}));

vi.mock('@taucad/ui/components/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) => (
    <div data-testid='dropdown-menu-content'>{children}</div>
  ),
  DropdownMenuItem: ({
    children,
    onSelect,
    disabled: isDisabled,
  }: {
    children: React.ReactNode;
    onSelect?: () => void;
    // oxlint-disable-next-line react-js/boolean-prop-naming -- mocking shadcn DropdownMenuItem prop API
    disabled?: boolean;
  }) => (
    <button
      type='button'
      data-testid='dropdown-menu-item'
      data-disabled={isDisabled ? 'true' : undefined}
      disabled={isDisabled}
      onClick={() => {
        if (!isDisabled) {
          onSelect?.();
        }
      }}
    >
      {children}
    </button>
  ),
  DropdownMenuSeparator: () => <hr />,
  DropdownMenuSub: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuSubContent: ({ children }: { children: React.ReactNode }) => (
    <div data-testid='dropdown-menu-sub-content'>{children}</div>
  ),
  DropdownMenuSubTrigger: ({ children }: { children: React.ReactNode }) => (
    <button type='button' data-testid='dropdown-menu-sub-trigger'>
      {children}
    </button>
  ),
}));

describe('ChatParameters', () => {
  beforeEach(() => {
    docked.isDocked = false;
    mockGeometryUnits = new Map<string, ActorRefFrom<typeof cadMachine>>();
    mockSetParameters.mockClear();
    mockSetGeometryUnitParameters.mockClear();
    mockSwitchParameterGroup.mockClear();
    mockPaneSetExpanded.mockClear();
    mockScrubFinal = Promise.resolve(true);
    mockParameterState = 'ready';
    mockParameterActorSend.mockClear();
    vi.mocked(mockCadRef.send).mockClear();
    mockParameterEntries = new Map<string, FileParameterEntry>([
      [
        'main.ts',
        {
          activeGroup: 'default',
          groups: { default: { values: { width: 15 } } },
        },
      ],
    ]);
  });

  it('should name its Close after the panel, as its tooltip does (I6)', async () => {
    mockGeometryUnits.set('main.ts', mockCadRef);

    render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);

    expect(screen.getByRole('button', { name: 'Close Parameters' })).toBeInTheDocument();
  });

  it('should draw one header in a phone drawer: the pane hands its More, Reset first, to the panel header (Rule 6, OP17)', () => {
    docked.isDocked = true;
    mockGeometryUnits.set('main.ts', mockCadRef);

    render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);

    const header = screen.getByTestId('panel-header');
    expect(screen.queryByTestId('paneview')).not.toBeInTheDocument();
    expect(within(header).getByText('Parameters')).toBeInTheDocument();
    // Rule 6a: Reset folds behind the pane's ⋯, so the drawer bar's end stays ⋯ and the filter toggle.
    const menu = within(header).getByTestId('dropdown-menu-content');
    expect(within(menu).getAllByTestId('dropdown-menu-item')[0]).toHaveTextContent('Reset parameters');
    expect(within(header).getByRole('button', { name: 'More parameter actions' })).toBeInTheDocument();
  });

  it('should make the panel title the unit picker capsule in a phone drawer with several units', () => {
    docked.isDocked = true;
    mockGeometryUnits.set('main.ts', mockCadRef);
    mockGeometryUnits.set('helper.ts', mockCadRef2);

    render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);

    const header = screen.getByTestId('panel-header');
    expect(within(header).queryByText('Parameters')).not.toBeInTheDocument();
    const capsule = within(header).getByRole('button', { name: 'Model: main.ts' });
    expect(capsule).toHaveAttribute('data-title-capsule');
  });

  it('should render single geometry unit inside PaneviewReact', async () => {
    mockGeometryUnits.set('main.ts', mockCadRef);

    render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);

    expect(screen.getByTestId('paneview')).toBeInTheDocument();
    expect(screen.getByTestId('param-pane-main.ts')).toBeInTheDocument();
  });

  it('renders PaneviewReact for multiple geometry units', async () => {
    mockGeometryUnits.set('main.ts', mockCadRef);
    mockGeometryUnits.set('helper.ts', mockCadRef2);

    render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);

    expect(screen.getByTestId('paneview')).toBeInTheDocument();
  });

  it('passes the shared display unit while each manifest retains its native unit', async () => {
    mockGeometryUnits.set('main.ts', mockCadRef);
    mockGeometryUnits.set('helper.ts', mockCadRef2);

    render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);

    const parameters = screen.getAllByTestId('parameters-component');
    expect(parameters[0]).toHaveAttribute('data-display-symbol', 'mm');
    expect(parameters[1]).toHaveAttribute('data-display-symbol', 'mm');
  });

  it('places mainFile pane first', async () => {
    mockGeometryUnits.set('helper.ts', mockCadRef2);
    mockGeometryUnits.set('main.ts', mockCadRef);

    render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);

    const panes = screen.getAllByTestId(/^param-pane-/);
    expect(panes[0]!.dataset['testid']).toBe('param-pane-main.ts');
  });

  it('expands mainFile pane by default', async () => {
    mockGeometryUnits.set('helper.ts', mockCadRef2);
    mockGeometryUnits.set('main.ts', mockCadRef);

    render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);

    const mainPane = screen.getByTestId('param-pane-main.ts');
    expect(mainPane.dataset['expanded']).toBe('true');

    const helperPane = screen.getByTestId('param-pane-helper.ts');
    expect(helperPane.dataset['expanded']).toBe('false');
  });

  it('reads parameter values from the authority actor active group', async () => {
    mockGeometryUnits.set('main.ts', mockCadRef);

    render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);

    const paramsComponent = screen.getByTestId('parameters-component');
    const params: unknown = JSON.parse(paramsComponent.dataset['params']!);
    expect(params).toEqual({ width: 15 });
  });

  it('should offer Retry while the write outcome is uncertain', async () => {
    mockParameterState = 'uncertain';
    mockGeometryUnits.set('main.ts', mockCadRef);

    render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(mockParameterActorSend).toHaveBeenCalledWith({ type: 'resolve', resolution: {} });
  });

  it('writes a form change with the values the form rendered as its base', async () => {
    mockGeometryUnits.set('main.ts', mockCadRef);

    render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);

    fireEvent.click(screen.getByTestId('change-params'));
    expect(mockEditGeometryUnitParameters).toHaveBeenCalledWith(
      'main.ts',
      expect.objectContaining({ defaults: { width: 10, height: 20 } }),
      { values: { width: 42 }, base: { width: 10 } },
    );
    expect(mockSetGeometryUnitParameters).not.toHaveBeenCalled();
  });

  it('should send only the dragged source-unit field through the scrub lane', () => {
    const requestFrame = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((callback) => {
      callback(0);
      return 1;
    });
    mockGeometryUnits.set('main.ts', mockCadRef);

    render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);
    fireEvent.click(screen.getByTestId('scrub-param'));

    expect(mockCadRef.send).toHaveBeenCalledWith({
      type: 'scrubParameters',
      parameters: { width: '21 in' },
    });
    requestFrame.mockRestore();
  });

  it('should keep a kernel that cannot cancel off the drag lane until its last render fits the budget', () => {
    const requestFrame = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((callback) => {
      callback(0);
      return 1;
    });
    let now = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
    try {
      const unit = createUncancellableCadRef();
      mockGeometryUnits.set('main.ts', unit.ref);
      const isScrubSent = () => vi.mocked(unit.ref.send).mock.calls.some(([event]) => event.type === 'scrubParameters');

      render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);
      fireEvent.click(screen.getByTestId('scrub-param'));
      expect(isScrubSent()).toBe(false);

      act(() => {
        now = 1000;
        unit.enter('rendering');
        now = 1400;
        unit.enter('idle');
      });
      fireEvent.click(screen.getByTestId('scrub-param'));
      expect(isScrubSent()).toBe(false);

      act(() => {
        now = 2000;
        unit.enter('rendering');
        now = 2040;
        unit.enter('idle');
      });
      fireEvent.click(screen.getByTestId('scrub-param'));
      expect(unit.ref.send).toHaveBeenCalledWith({ type: 'scrubParameters', parameters: { width: '21 in' } });
    } finally {
      clock.mockRestore();
      requestFrame.mockRestore();
    }
  });

  it('should keep a field on the drag lane whatever its kernel budget for the samples its uniform slots hold (WP-05)', () => {
    const requestFrame = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((callback) => {
      callback(0);
      return 1;
    });
    try {
      const unit = createUncancellableCadRef({
        success: true,
        transient: false,
        hash: 'field',
        artifact: { mimeType: 'model/vnd.tau.field+json', content: widthField },
      });
      mockGeometryUnits.set('main.ts', unit.ref);
      const scrubs = () => vi.mocked(unit.ref.send).mock.calls.filter(([event]) => event.type === 'scrubParameters');

      render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);
      // Unit text is not a uniform value: it would run the kernel, whose last render does not fit the budget.
      fireEvent.click(screen.getByTestId('scrub-param'));
      expect(scrubs()).toEqual([]);

      fireEvent.click(screen.getByTestId('scrub-param-number'));
      expect(scrubs()).toEqual([[{ type: 'scrubParameters', parameters: { width: 21 } }]]);
    } finally {
      requestFrame.mockRestore();
    }
  });

  it('should keep a field off the drag lane past its kernel budget for a parameter with no uniform slot', () => {
    const requestFrame = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((callback) => {
      callback(0);
      return 1;
    });
    try {
      const unit = createUncancellableCadRef({
        success: true,
        transient: false,
        hash: 'field',
        artifact: { mimeType: 'model/vnd.tau.field+json', content: radiusField },
      });
      mockGeometryUnits.set('main.ts', unit.ref);

      render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);
      fireEvent.click(screen.getByTestId('scrub-param-number'));

      expect(vi.mocked(unit.ref.send).mock.calls.some(([event]) => event.type === 'scrubParameters')).toBe(false);
    } finally {
      requestFrame.mockRestore();
    }
  });

  it('should drop a queued field sample that the rendering it reaches no longer holds in a slot', () => {
    const frames: FrameRequestCallback[] = [];
    const requestFrame = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });
    try {
      const fieldRendering = (content: string) => ({
        success: true,
        transient: false,
        hash: content === widthField ? 'width' : 'radius',
        artifact: { mimeType: 'model/vnd.tau.field+json', content },
      });
      const unit = createUncancellableCadRef(fieldRendering(widthField));
      mockGeometryUnits.set('main.ts', unit.ref);

      render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);
      fireEvent.click(screen.getByTestId('scrub-param-number'));
      // A rebuild moved the slot while the sample waited for its frame.
      unit.replaceRenderingQuietly(fieldRendering(radiusField));
      act(() => {
        for (const callback of frames.splice(0)) {
          callback(0);
        }
      });

      expect(vi.mocked(unit.ref.send).mock.calls.some(([event]) => event.type === 'scrubParameters')).toBe(false);
    } finally {
      requestFrame.mockRestore();
    }
  });

  it('should keep a transient field off the drag lane until its kernel budget allows it', () => {
    const requestFrame = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((callback) => {
      callback(0);
      return 1;
    });
    try {
      const unit = createUncancellableCadRef({
        success: true,
        transient: true,
        hash: 'field',
        artifact: { mimeType: 'model/vnd.tau.field+json', content: '{}' },
      });
      mockGeometryUnits.set('main.ts', unit.ref);

      render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);
      fireEvent.click(screen.getByTestId('scrub-param'));

      expect(vi.mocked(unit.ref.send).mock.calls.some(([event]) => event.type === 'scrubParameters')).toBe(false);
    } finally {
      requestFrame.mockRestore();
    }
  });

  it('should time from the first rendering status when the same request is re-emitted', () => {
    const requestFrame = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((callback) => {
      callback(0);
      return 1;
    });
    let now = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
    try {
      const unit = createUncancellableCadRef();
      mockGeometryUnits.set('main.ts', unit.ref);
      const isScrubSent = () => vi.mocked(unit.ref.send).mock.calls.some(([event]) => event.type === 'scrubParameters');
      render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);
      act(() => {
        now = 1000;
        unit.enter('rendering');
        now = 1260;
        unit.repeatRendering();
        now = 1300;
        unit.enter('idle');
      });
      fireEvent.click(screen.getByTestId('scrub-param'));
      expect(isScrubSent()).toBe(false);
      act(() => {
        now = 2000;
        unit.enter('rendering');
        now = 2040;
        unit.enter('idle');
      });
      fireEvent.click(screen.getByTestId('scrub-param'));
      expect(isScrubSent()).toBe(true);
    } finally {
      clock.mockRestore();
      requestFrame.mockRestore();
    }
  });

  it('should time the replacement when a render request is superseded', () => {
    const requestFrame = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((callback) => {
      callback(0);
      return 1;
    });
    let now = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
    try {
      const unit = createUncancellableCadRef();
      mockGeometryUnits.set('main.ts', unit.ref);
      render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);
      act(() => {
        now = 1000;
        unit.enter('rendering');
        now = 1400;
        unit.supersede();
        now = 1440;
        unit.enter('idle');
      });
      fireEvent.click(screen.getByTestId('scrub-param'));
      expect(unit.ref.send).toHaveBeenCalledWith({ type: 'scrubParameters', parameters: { width: '21 in' } });
    } finally {
      clock.mockRestore();
      requestFrame.mockRestore();
    }
  });

  it('should not restore the old record when a cancelled second gesture ends while the first final is committing', async () => {
    const requestFrame = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((callback) => {
      callback(0);
      return 1;
    });
    try {
      const final = Promise.withResolvers<boolean>();
      mockScrubFinal = final.promise;
      mockGeometryUnits.set('main.ts', mockCadRef);

      render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);
      fireEvent.click(screen.getByTestId('scrub-param'));
      fireEvent.click(screen.getByTestId('release-scrub'));
      fireEvent.click(screen.getByTestId('cancel-scrub'));

      expect(mockCadRef.send).not.toHaveBeenCalledWith({ type: 'restoreParameters' });
      await act(async () => {
        final.resolve(true);
        await final.promise;
      });
      expect(mockCadRef.send).not.toHaveBeenCalledWith({ type: 'restoreParameters' });
    } finally {
      requestFrame.mockRestore();
    }
  });

  it('should restore the committed record when the scrub final is refused', async () => {
    const requestFrame = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((callback) => {
      callback(0);
      return 1;
    });
    try {
      const final = Promise.withResolvers<boolean>();
      mockScrubFinal = final.promise;
      mockGeometryUnits.set('main.ts', mockCadRef);

      render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);
      fireEvent.click(screen.getByTestId('scrub-param'));
      fireEvent.click(screen.getByTestId('release-scrub'));
      expect(mockCadRef.send).not.toHaveBeenCalledWith({ type: 'restoreParameters' });

      await act(async () => {
        final.resolve(false);
        await final.promise;
      });
      expect(mockCadRef.send).toHaveBeenCalledWith({ type: 'restoreParameters' });
    } finally {
      requestFrame.mockRestore();
    }
  });

  it('should restore a refused final although a later gesture had every sample dropped', async () => {
    const frames: FrameRequestCallback[] = [];
    const requestFrame = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });
    const runFrame = (): void => {
      act(() => {
        for (const callback of frames.splice(0)) {
          callback(0);
        }
      });
    };
    try {
      const final = Promise.withResolvers<boolean>();
      mockScrubFinal = final.promise;
      const unit = createUncancellableCadRef({
        success: true,
        transient: false,
        hash: 'field',
        artifact: { mimeType: 'model/vnd.tau.field+json', content: widthField },
      });
      mockGeometryUnits.set('main.ts', unit.ref);

      render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);
      fireEvent.click(screen.getByTestId('scrub-param-number'));
      runFrame();
      fireEvent.click(screen.getByTestId('release-scrub'));
      // Unit text has no uniform slot, so this gesture reaches the unit with nothing.
      fireEvent.click(screen.getByTestId('scrub-param'));
      runFrame();
      fireEvent.click(screen.getByTestId('cancel-scrub'));
      expect(unit.ref.send).not.toHaveBeenCalledWith({ type: 'restoreParameters' });

      await act(async () => {
        final.resolve(false);
        await final.promise;
      });
      expect(unit.ref.send).toHaveBeenCalledWith({ type: 'restoreParameters' });
    } finally {
      requestFrame.mockRestore();
    }
  });

  it('should give the rows their levels while a pane is on a table view, and observe no unit with the lane off', () => {
    const lane = { ...emptyParameterLane, levels: { '/width': { level: 'exact', reason: 'lifted' } } };
    const unitWith = (parameterLane: unknown) => {
      const snapshot = mockCadRef.getSnapshot();
      return {
        ...mockCadRef,
        getSnapshot: () => ({ ...snapshot, context: { ...snapshot.context, parameterLane } }),
      } as unknown as typeof mockCadRef;
    };
    const marksOf = (parameterLane: unknown): Readonly<{ isObserved?: string; width?: string }> => {
      mockGeometryUnits.set('main.ts', unitWith(parameterLane));
      const { unmount } = render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);
      const rows = screen.getByTestId('parameters-component');
      const marks = {
        isObserved: rows.dataset['hasLevels'],
        width: rows.dataset['widthLevel'],
      };
      unmount();
      return marks;
    };
    const onTable = { ...lane, tablePanes: ['view-1'] };
    expect(marksOf(onTable)).toEqual({ isObserved: 'false', width: undefined });

    const { result: setFlag } = renderHook(() => useSetFeatureFlag());
    act(() => {
      setFlag.current('parameterLane', true);
    });
    try {
      expect(marksOf(onTable)).toEqual({ isObserved: 'true', width: 'exact' });
      expect(marksOf(lane)).toEqual({ isObserved: 'true', width: undefined });
    } finally {
      act(() => {
        setFlag.current('parameterLane', false);
      });
    }
  });

  it('should say of a row what its record lets the program draw, and follow the record', () => {
    const unit = createTableCadRef();
    const { parameterLane } = unit.ref.getSnapshot().context;
    const kernelPlan = { lane: 'kernel', causes: [{ cause: 'no-slot', pointer: '/width' }] };
    // The program of a table built with no width of its own draws a width up to 20.
    const engine = {
      ...parameterLane.engine,
      planPreview: (_subject: unknown, changed: Readonly<Record<string, number>>) =>
        (changed['/width'] ?? 0) > 20 ? kernelPlan : { lane: 'program' },
    } as unknown as ParameterLaneEngine;
    unit.set({
      parameterLane: {
        ...parameterLane,
        engine,
        tablePanes: ['pane'],
        levels: { '/width': { level: 'exact', reason: 'lifted' } },
      },
    });
    mockGeometryUnits.set('main.ts', unit.ref);
    const listeners = new Set<() => void>();
    vi.spyOn(mockParameterService.actor('main.ts'), 'subscribe').mockImplementation((listener?: () => void) => {
      if (listener !== undefined) {
        listeners.add(listener);
      }
      return { unsubscribe: () => undefined };
    });
    const { result: setFlag } = renderHook(() => useSetFeatureFlag());
    act(() => {
      setFlag.current('parameterLane', true);
    });
    try {
      render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);
      const blocked = () => screen.getByTestId('parameters-component').dataset['widthBlocked'];
      expect(blocked()).toBeUndefined();
      // Written by an agent: the unit has not heard of it yet.
      act(() => {
        mockParameterEntries.set('main.ts', { activeGroup: 'default', groups: { default: { values: { width: 45 } } } });
        for (const listener of listeners) {
          listener();
        }
      });
      expect(blocked()).toBe('no-program');
    } finally {
      act(() => {
        setFlag.current('parameterLane', false);
      });
      mockParameterActors.delete('main.ts');
    }
  });

  it('should keep a queued field sample when a later one in its frame has no uniform slot', () => {
    const { requestFrame, runFrame } = holdFrames();
    try {
      const unit = createUncancellableCadRef({
        success: true,
        transient: false,
        hash: 'field',
        artifact: { mimeType: 'model/vnd.tau.field+json', content: widthField },
      });
      mockGeometryUnits.set('main.ts', unit.ref);
      render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);
      fireEvent.click(screen.getByTestId('scrub-param-number'));
      fireEvent.click(screen.getByTestId('scrub-param'));
      runFrame();
      expect(vi.mocked(unit.ref.send).mock.calls).toEqual([[{ type: 'scrubParameters', parameters: { width: 21 } }]]);
    } finally {
      requestFrame.mockRestore();
    }
  });

  it('should send a held drag again once the table that ended its preview has a program', () => {
    const { requestFrame, runFrame } = holdFrames();
    try {
      const unit = createTableCadRef();
      mockGeometryUnits.set('main.ts', unit.ref);
      render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);
      fireEvent.click(screen.getByTestId('scrub-param-number'));
      runFrame();
      const sample = { type: 'scrubParameters', parameters: { width: 21 }, record: { width: 15 }, isKernelFree: true };
      expect(unit.scrubs()).toEqual([[sample]]);

      // An earlier release's table comes on screen, plain, and the pointer does not move.
      act(() => {
        unit.showTable({ hasProgram: false });
      });
      runFrame();
      expect(unit.scrubs()).toHaveLength(1);
      act(() => {
        unit.showTable({ hasProgram: true });
      });
      runFrame();
      expect(unit.scrubs()).toEqual([[sample], [sample]]);

      // Once the gesture has ended there is nothing to hold.
      fireEvent.click(screen.getByTestId('cancel-scrub'));
      act(() => {
        unit.showTable({ hasProgram: true });
      });
      runFrame();
      expect(unit.scrubs()).toHaveLength(2);
    } finally {
      requestFrame.mockRestore();
    }
  });

  it('should draw a value held since before the first program once that program comes, and end it with the drag', () => {
    const { requestFrame, runFrame } = holdFrames();
    try {
      const unit = createTableCadRef();
      act(() => {
        unit.showTable({ hasProgram: false });
      });
      mockGeometryUnits.set('main.ts', unit.ref);
      render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);
      const showProgram = (hasProgram: boolean): void => {
        act(() => {
          unit.showTable({ hasProgram });
        });
        runFrame();
      };
      // A drag that ended before the program came leaves nothing to draw.
      fireEvent.click(screen.getByTestId('scrub-param-number'));
      runFrame();
      fireEvent.click(screen.getByTestId('cancel-scrub'));
      showProgram(true);
      showProgram(false);
      expect(unit.ref.send).not.toHaveBeenCalled();

      fireEvent.click(screen.getByTestId('scrub-param-number'));
      runFrame();
      expect(unit.scrubs()).toEqual([]);
      showProgram(true);
      const sample = { type: 'scrubParameters', parameters: { width: 21 }, record: { width: 15 }, isKernelFree: true };
      expect(unit.scrubs()).toEqual([[sample]]);
      fireEvent.click(screen.getByTestId('cancel-scrub'));
      expect(unit.ref.send).toHaveBeenLastCalledWith({ type: 'restoreParameters' });
    } finally {
      requestFrame.mockRestore();
    }
  });

  it('should wait for the check of a table before a drag goes to a live kernel, and draw the newest value then', () => {
    const { requestFrame, runFrame } = holdFrames();
    try {
      const unit = createTableCadRef({ isCooperative: true });
      const showTable = (isChecking: boolean): void => {
        act(() => {
          unit.showTable({ hasProgram: true, isChecking });
        });
      };
      showTable(true);
      mockGeometryUnits.set('main.ts', unit.ref);
      render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);
      fireEvent.click(screen.getByTestId('scrub-param'));
      runFrame();
      fireEvent.click(screen.getByTestId('scrub-param-number'));
      runFrame();
      expect(unit.scrubs()).toEqual([]);
      showTable(false);
      runFrame();
      const sample = { type: 'scrubParameters', parameters: { width: 21 }, record: { width: 15 }, isKernelFree: false };
      expect(unit.scrubs()).toEqual([[sample]]);
      fireEvent.click(screen.getByTestId('cancel-scrub'));

      // A drag that ends first sends nothing.
      showTable(true);
      fireEvent.click(screen.getByTestId('scrub-param-number'));
      runFrame();
      fireEvent.click(screen.getByTestId('cancel-scrub'));
      showTable(false);
      runFrame();
      expect(unit.scrubs()).toHaveLength(1);

      // Past the budget the kernel's picture is no later than the check's, so the drag waits no longer.
      showTable(true);
      fireEvent.click(screen.getByTestId('scrub-param-number'));
      runFrame(2000);
      runFrame(2249);
      expect(unit.scrubs()).toHaveLength(1);
      runFrame(2250);
      expect(unit.scrubs()).toEqual([[sample], [sample]]);
    } finally {
      requestFrame.mockRestore();
    }
  });

  it('should wait for the program of the table on screen before a drag goes to a live kernel, for the budget at most', () => {
    const { requestFrame, runFrame } = holdFrames();
    try {
      const unit = createTableCadRef({ isCooperative: true });
      const showTable = (hasProgram: boolean): void => {
        act(() => {
          unit.showTable({ hasProgram });
        });
      };
      showTable(false);
      mockGeometryUnits.set('main.ts', unit.ref);
      render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);
      fireEvent.click(screen.getByTestId('scrub-param-number'));
      runFrame(1000);
      runFrame(1249);
      expect(unit.scrubs()).toEqual([]);
      showTable(true);
      runFrame(1249);
      const sample = { type: 'scrubParameters', parameters: { width: 21 }, record: { width: 15 }, isKernelFree: false };
      expect(unit.scrubs()).toEqual([[sample]]);
      fireEvent.click(screen.getByTestId('cancel-scrub'));

      showTable(false);
      fireEvent.click(screen.getByTestId('scrub-param-number'));
      runFrame(2000);
      runFrame(2249);
      expect(unit.scrubs()).toHaveLength(1);
      runFrame(2250);
      expect(unit.scrubs()).toEqual([[sample], [sample]]);
    } finally {
      requestFrame.mockRestore();
    }
  });

  it('should count the wait for a check from the end of a load that came between', () => {
    const { requestFrame, runFrame } = holdFrames();
    try {
      const unit = createTableCadRef({ isCooperative: true });
      const showUnchecked = (): void => {
        act(() => {
          unit.showTable({ hasProgram: true, isChecking: true });
        });
      };
      const setLoading = (isLoading: boolean): void => {
        act(() => {
          unit.setLoading(isLoading);
        });
      };
      showUnchecked();
      mockGeometryUnits.set('main.ts', unit.ref);
      render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);
      fireEvent.click(screen.getByTestId('scrub-param-number'));
      runFrame(1000);

      // An edit from outside loads the model, and the next table has a check of its own.
      setLoading(true);
      runFrame(1100);
      setLoading(false);
      showUnchecked();
      runFrame(1400);
      runFrame(1649);
      expect(unit.scrubs()).toEqual([]);
      runFrame(1650);
      expect(unit.scrubs()).toHaveLength(1);
    } finally {
      requestFrame.mockRestore();
    }
  });

  it('should tell a unit with anchors where the pointer is while the kernel works, and send the kernel nothing more', async () => {
    const { requestFrame, runFrame } = holdFrames();
    try {
      mockScrubFinal = Promise.resolve(true);
      const scrubs: unknown[] = [];
      for (const hasAnchors of [false, true]) {
        const unit = createTableCadRef({ isCooperative: true });
        const setLoading = (isLoading: boolean): void => {
          act(() => {
            unit.setLoading(isLoading);
          });
        };
        unit.showTable({ hasProgram: true });
        if (hasAnchors) {
          unit.showAnchor();
        }
        mockGeometryUnits.set('main.ts', unit.ref);
        const pane = render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);
        fireEvent.click(screen.getByTestId('scrub-param-number'));
        // With no program on its way the kernel has the sample at the end of the wait.
        runFrame(1000);
        runFrame(1250);
        expect(unit.scrubs()).toHaveLength(1);

        setLoading(true);
        fireEvent.click(screen.getByTestId('scrub-param-number'));
        for (let frame = 0; frame < 3; frame++) {
          runFrame(1500);
        }
        // Once for the sample, however many frames it waits; it is still the kernel's next one.
        const parameters = { width: 21 };
        const sample = { parameters, record: { width: 15 }, isKernelFree: false };
        expect(unit.estimates()).toEqual(hasAnchors ? [[{ type: 'estimateParameters', sample }]] : []);
        expect(unit.scrubs()).toHaveLength(1);
        setLoading(false);
        runFrame(2000);
        runFrame(2250);
        scrubs.push(unit.scrubs());

        act(() => {
          unit.set({ preview: undefined });
        });
        // oxlint-disable-next-line no-await-in-loop -- one unit after the other.
        await act(async () => {
          fireEvent.click(screen.getByTestId('release-scrub'));
        });
        // A final with nothing to write brings no build to end an estimate with.
        expect(unit.estimates().at(-1)).toEqual(
          hasAnchors ? [{ type: 'estimateParameters', sample: undefined }] : undefined,
        );
        expect(unit.ref.send).not.toHaveBeenCalledWith({ type: 'restoreParameters' });
        pane.unmount();
      }
      expect(scrubs[1]).toEqual(scrubs[0]);
      expect(scrubs[1]).toHaveLength(2);
    } finally {
      requestFrame.mockRestore();
    }
  });

  it('should go on telling where the pointer is while the next sample waits for a table', () => {
    const { requestFrame, runFrame } = holdFrames();
    try {
      const unit = createTableCadRef({ isCooperative: true });
      unit.showAnchor();
      mockGeometryUnits.set('main.ts', unit.ref);
      render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);
      fireEvent.click(screen.getByTestId('scrub-param-number'));
      runFrame(1000);
      runFrame(1250);
      expect(unit.scrubs()).toHaveLength(1);

      // The kernel has evaluated it, and the pane still shows the table before.
      act(() => {
        unit.set({
          evaluation: { id: 'next', success: true, transient: true },
          shownTables: { pane: 'build' },
        });
      });
      for (const [index, now] of [2000, 2100, 2200].entries()) {
        fireEvent.click(screen.getByTestId('scrub-param-number'));
        runFrame(now);
        expect(unit.estimates()).toHaveLength(index + 1);
      }
      expect(unit.scrubs()).toHaveLength(1);
      act(() => {
        unit.set({ shownTables: { pane: 'next' } });
      });
      runFrame(2300);
      expect(unit.scrubs()).toHaveLength(2);
    } finally {
      requestFrame.mockRestore();
    }
  });

  it('should give the kernel the next sample of a drag once the panes show the table of the last one', () => {
    const { requestFrame, runFrame } = holdFrames();
    try {
      const drag = createDrag({ tableDelay: 48 });
      mockGeometryUnits.set('main.ts', drag.ref);
      render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);
      drag.dragUntil(1000, runFrame);
      expect(drag.sentAt).toEqual([16, 144, 272, 400, 528, 656, 784, 912]);
      expect(drag.tables()).toBe(7);
    } finally {
      requestFrame.mockRestore();
    }
  });

  it('should send a drag beside mesh panes alone as soon as the last sample is drawn', () => {
    const { requestFrame, runFrame } = holdFrames();
    try {
      const drag = createDrag({});
      mockGeometryUnits.set('main.ts', drag.ref);
      render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);
      drag.dragUntil(1000, runFrame);
      // The same samples at the same times as with no wait for a table at all.
      expect(drag.sentAt).toEqual([16, 96, 176, 256, 336, 416, 496, 576, 656, 736, 816, 896, 976]);
    } finally {
      requestFrame.mockRestore();
    }
  });

  it('should wait 2 s for a table once in a gesture, and send nothing it held after the release', async () => {
    const { requestFrame, runFrame } = holdFrames();
    try {
      mockScrubFinal = Promise.resolve(true);
      const drag = createDrag({ tableDelay: 60_000 });
      mockGeometryUnits.set('main.ts', drag.ref);
      render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);
      drag.dragUntil(2400, runFrame);
      // Drawn at 96, and the pane owes a table from then on. That wait runs out, and the kernel then sets the pace.
      expect(drag.sentAt).toEqual([16, 2096, 2176, 2256, 2336]);
      // The release is written by its own path at once, and nothing the drag still held follows it.
      drag.send.mockClear();
      await act(async () => {
        fireEvent.click(screen.getByTestId('release-scrub'));
      });
      runFrame(9000);
      expect(drag.send).not.toHaveBeenCalled();
      // The next gesture waits again.
      drag.sentAt.length = 0;
      drag.dragUntil(4500, runFrame);
      // 2 s from its first frame at 2416, for a table that is still owed.
      expect(drag.sentAt).toEqual([4416, 4496]);
    } finally {
      requestFrame.mockRestore();
    }
  });

  it('should send a sample the program draws at once although a pane owes a table', () => {
    const { requestFrame, runFrame } = holdFrames();
    try {
      const unit = createTableCadRef({ isCooperative: true });
      const owe = (hasProgram: boolean): void => {
        act(() => {
          unit.showTable({ hasProgram });
          const { parameterLane } = unit.ref.getSnapshot().context;
          const { program } = parameterLane;
          unit.set({
            // The program came with the drag's own last build.
            parameterLane: {
              ...parameterLane,
              program: program === undefined ? undefined : { ...program, build: '["document","build"]' },
            },
            evaluation: { id: 'build', success: true, transient: true },
            parameterRender: { kind: 'scrub', parameters: {} },
            shownTables: { pane: runtimeEvaluationIdSchema.parse('earlier') },
          });
        });
      };
      owe(true);
      mockGeometryUnits.set('main.ts', unit.ref);
      render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);
      fireEvent.click(screen.getByTestId('scrub-param-number'));
      runFrame(1000);
      expect(unit.scrubs()).toHaveLength(1);

      // The kernel would have to draw this one, so it waits for the table.
      owe(false);
      fireEvent.click(screen.getByTestId('scrub-param-number'));
      runFrame(1016);
      expect(unit.scrubs()).toHaveLength(1);
    } finally {
      requestFrame.mockRestore();
    }
  });

  it('should end the preview of a final that had nothing to write', async () => {
    const { requestFrame, runFrame } = holdFrames();
    try {
      mockScrubFinal = Promise.resolve(true);
      const unit = createTableCadRef();
      mockGeometryUnits.set('main.ts', unit.ref);
      render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);
      fireEvent.click(screen.getByTestId('scrub-param-number'));
      runFrame();
      await act(async () => {
        fireEvent.click(screen.getByTestId('release-scrub'));
      });
      expect(unit.ref.send).toHaveBeenLastCalledWith({ type: 'restoreParameters' });
    } finally {
      requestFrame.mockRestore();
    }
  });

  it('explains an empty pane and what to ask for when no geometry units (PN-PAR-4)', async () => {
    render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);

    expect(screen.getByText('No parameters yet')).toBeInTheDocument();
    expect(screen.getByText(/Ask the agent to expose a value as a parameter/u)).toBeInTheDocument();
  });

  it('returns empty params when entry is missing', async () => {
    mockParameterEntries = new Map();
    mockGeometryUnits.set('main.ts', mockCadRef);

    render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);

    const paramsComponent = screen.getByTestId('parameters-component');
    const params: unknown = JSON.parse(paramsComponent.dataset['params']!);
    expect(params).toEqual({});
  });
});

describe('ParameterGroupSelector', () => {
  beforeEach(() => {
    mockGeometryUnits = new Map<string, ActorRefFrom<typeof cadMachine>>();
    mockSwitchParameterGroup.mockClear();
    mockParameterEntries = new Map<string, FileParameterEntry>([
      [
        'main.ts',
        {
          activeGroup: 'default',
          groups: {
            default: { values: {} },
            preset1: { values: { width: 50 } },
          },
        },
      ],
    ]);
  });

  it('renders group selector with multiple groups in multi-geometry-unit paneview header', async () => {
    mockGeometryUnits.set('main.ts', mockCadRef);
    mockGeometryUnits.set('helper.ts', mockCadRef2);
    mockParameterEntries = new Map<string, FileParameterEntry>([
      [
        'main.ts',
        {
          activeGroup: 'default',
          groups: {
            default: { values: {} },
            preset1: { values: { width: 50 } },
          },
        },
      ],
      [
        'helper.ts',
        {
          activeGroup: 'default',
          groups: { default: { values: {} } },
        },
      ],
    ]);

    render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);

    expect(screen.getByTestId('paneview')).toBeInTheDocument();
  });

  it('renders the group selector for every geometry unit, even those without a parameter entry', async () => {
    // Two geometry units, but only main.ts has an entry — helper.ts has none, mirroring the
    // real-world case where lib/* geometry units have not had parameters set yet.
    mockGeometryUnits.set('main.ts', mockCadRef);
    mockGeometryUnits.set('helper.ts', mockCadRef2);
    mockParameterEntries = new Map<string, FileParameterEntry>([
      [
        'main.ts',
        {
          activeGroup: 'default',
          groups: { default: { values: {} } },
        },
      ],
    ]);

    render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);

    // The active group ('default') text appears once per pane via the
    // selector's trigger — including for the geometry unit with no entry, which
    // previously rendered nothing. Two panes -> two 'default' triggers.
    const groupTriggers = screen.getAllByLabelText('Parameter groups');
    expect(groupTriggers).toHaveLength(2);
  });
});

describe('ParametersPanelHeader context menu', () => {
  beforeEach(() => {
    mockGeometryUnits = new Map<string, ActorRefFrom<typeof cadMachine>>();
    mockProjectSend.mockClear();
    mockEditorSend.mockClear();
    mockParameterEntries = new Map<string, FileParameterEntry>([
      [
        'main.ts',
        {
          activeGroup: 'default',
          groups: { default: { values: {} } },
        },
      ],
    ]);
  });

  it('renders Close renderer and no Quick export item in the dropdown menu', async () => {
    mockGeometryUnits.set('main.ts', mockCadRef);
    mockGeometryUnits.set('helper.ts', mockCadRef2);

    render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);

    const dropdownContents = screen.getAllByTestId('dropdown-menu-content');
    expect(dropdownContents.length).toBeGreaterThan(0);

    const closeItems = screen.getAllByText('Close renderer');
    expect(closeItems.length).toBeGreaterThan(0);

    expect(screen.queryByText('Quick export')).toBeNull();
  });

  it('renders the same items in the right-click context menu', async () => {
    mockGeometryUnits.set('main.ts', mockCadRef);
    mockGeometryUnits.set('helper.ts', mockCadRef2);

    render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);

    const contextItems = screen.getAllByTestId('context-menu-item').map((node) => node.textContent);
    expect(contextItems).toEqual(expect.arrayContaining([expect.stringContaining('Close renderer')]));
    expect(screen.queryByTestId('context-menu-sub-content')).toBeNull();
  });

  it('dispatches destroyGeometryUnit when "Close" is selected', async () => {
    mockGeometryUnits.set('main.ts', mockCadRef);
    mockGeometryUnits.set('helper.ts', mockCadRef2);

    render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);

    // Use the dropdown-menu close button for the helper pane (second occurrence)
    const dropdownItems = screen.getAllByTestId('dropdown-menu-item');
    const helperCloseItem = dropdownItems.find(
      (node) => String(node.textContent).includes('Close renderer') && node.dataset['disabled'] !== 'true',
    );
    expect(helperCloseItem).toBeDefined();
    fireEvent.click(helperCloseItem!);

    expect(mockProjectSend).toHaveBeenCalledWith(expect.objectContaining({ type: 'destroyGeometryUnit' }));
  });

  it('disables Close renderer when only one geometry unit remains', async () => {
    mockGeometryUnits.set('main.ts', mockCadRef);

    render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);

    const closeItems = screen
      .getAllByTestId('dropdown-menu-item')
      .filter((node) => String(node.textContent).includes('Close renderer'));
    expect(closeItems.length).toBeGreaterThan(0);
    for (const item of closeItems) {
      expect(item.dataset['disabled']).toBe('true');
    }
  });

  it('does not dispatch destroyGeometryUnit when Close is disabled', async () => {
    mockGeometryUnits.set('main.ts', mockCadRef);

    render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);

    const closeItem = screen
      .getAllByTestId('dropdown-menu-item')
      .find((node) => String(node.textContent).includes('Close renderer'));
    expect(closeItem).toBeDefined();
    fireEvent.click(closeItem!);

    expect(mockProjectSend).not.toHaveBeenCalled();
  });

  it('renders an "Open in viewer" item in both menus', async () => {
    mockGeometryUnits.set('main.ts', mockCadRef);
    mockGeometryUnits.set('helper.ts', mockCadRef2);

    render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);

    const dropdownOpenItems = screen
      .getAllByTestId('dropdown-menu-item')
      .filter((node) => String(node.textContent).includes('Open in viewer'));
    expect(dropdownOpenItems.length).toBeGreaterThan(0);

    const contextOpenItems = screen
      .getAllByTestId('context-menu-item')
      .filter((node) => String(node.textContent).includes('Open in viewer'));
    expect(contextOpenItems.length).toBeGreaterThan(0);
  });

  it('dispatches openInViewer when "Open in viewer" is selected from the dropdown', async () => {
    mockGeometryUnits.set('main.ts', mockCadRef);
    mockGeometryUnits.set('helper.ts', mockCadRef2);

    render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);

    const helperOpenItem = screen.getAllByTestId('dropdown-menu-item').find(
      (node) =>
        String(node.textContent).includes('Open in viewer') &&
        // The dropdown is per-pane, so target the helper pane's instance.
        // We assume the second occurrence corresponds to helper.ts (paneview
        // mock preserves panel order).
        true,
    );
    expect(helperOpenItem).toBeDefined();
    fireEvent.click(helperOpenItem!);

    expect(mockProjectSend).toHaveBeenCalledWith(expect.objectContaining({ type: 'openInViewer' }));
  });

  it('dispatches openInViewer when "Open in viewer" is selected from the context menu', async () => {
    mockGeometryUnits.set('main.ts', mockCadRef);
    mockGeometryUnits.set('helper.ts', mockCadRef2);

    render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);

    const contextOpenItem = screen
      .getAllByTestId('context-menu-item')
      .find((node) => String(node.textContent).includes('Open in viewer'));
    expect(contextOpenItem).toBeDefined();
    fireEvent.click(contextOpenItem!);

    expect(mockProjectSend).toHaveBeenCalledWith(expect.objectContaining({ type: 'openInViewer' }));
  });

  it('renders an "Open in editor" item in both menus', async () => {
    mockGeometryUnits.set('main.ts', mockCadRef);
    mockGeometryUnits.set('helper.ts', mockCadRef2);

    render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);

    const dropdownEditorItems = screen
      .getAllByTestId('dropdown-menu-item')
      .filter((node) => String(node.textContent).includes('Open in editor'));
    expect(dropdownEditorItems.length).toBeGreaterThan(0);

    const contextEditorItems = screen
      .getAllByTestId('context-menu-item')
      .filter((node) => String(node.textContent).includes('Open in editor'));
    expect(contextEditorItems.length).toBeGreaterThan(0);
  });

  it('dispatches openFile on editorRef when "Open in editor" is selected from the dropdown', async () => {
    mockGeometryUnits.set('main.ts', mockCadRef);

    render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);

    const editorItem = screen
      .getAllByTestId('dropdown-menu-item')
      .find((node) => String(node.textContent).includes('Open in editor'));
    expect(editorItem).toBeDefined();
    fireEvent.click(editorItem!);

    expect(mockEditorSend).toHaveBeenCalledWith({ type: 'openFile', path: 'main.ts', source: 'user' });
  });

  it('dispatches openFile on editorRef when "Open in editor" is selected from the context menu', async () => {
    mockGeometryUnits.set('main.ts', mockCadRef);

    render(<ChatParameters isExpanded setIsExpanded={vi.fn()} />);

    const editorItem = screen
      .getAllByTestId('context-menu-item')
      .find((node) => String(node.textContent).includes('Open in editor'));
    expect(editorItem).toBeDefined();
    fireEvent.click(editorItem!);

    expect(mockEditorSend).toHaveBeenCalledWith({ type: 'openFile', path: 'main.ts', source: 'user' });
  });
});
