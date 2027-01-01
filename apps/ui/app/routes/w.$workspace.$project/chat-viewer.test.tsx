import { measurementIdSchema } from '@taucad/project-core/measurement-id';
import { MemoryRouter } from 'react-router';
import type { MockInstance } from 'vitest';
import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest';
import { act, render, renderHook, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { Profiler, useSyncExternalStore } from 'react';
import type { RefObject } from 'react';
import { getLiveViewOptions, setLiveViewOptions } from '#workbench-records/live-view-options.js';
import { KeyboardProvider } from '@taucad/ui/components/keyboard';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { canDrawFieldView } from '#lib/field-view-support.js';
import { createOpenWaitRecord, openWaitContext } from '#hooks/use-wait-start.js';
import type { OpenWait } from '#hooks/use-wait-start.js';
import { WaitClockProvider } from '@taucad/ui/hooks/use-wait-clock';
import { createActor, createAsyncLogic } from 'xstate';
import type { ActorRefFrom } from 'xstate';
import type { DockviewPanelApi } from 'dockview-react';
import type { GeometryComponentManifest } from '@taucad/types';
import type { Artifact, Evaluation, KernelIssue, Rendering, ViewUpdateOutcome } from '@taucad/runtime';
import { createFieldRender } from '@taucad/field-core';
import { createMockRuntimeDocument } from '@taucad/runtime-testing';
import type { MockRuntimeDocumentFixture } from '@taucad/runtime-testing';
import { workbenchRecords, workbenchViewIdSchema } from '@taucad/workbench';
import { createEmptyGlb } from '@taucad/geometry-core';
import { defaultOperationTimeout } from '@taucad/ui-core/constants/editor.constants';
import { defaultGraphicsSettings } from '@taucad/viewer/graphics/graphics-settings';
import type { GraphicsViewSettings, PinnedMeasurement } from '@taucad/viewer/graphics/graphics-settings';
import type { cadMachine, FieldPreview } from '#machines/cad.machine.js';
import { emptyParameterLane } from '#machines/parameter-lane.js';
import type { ParameterLane, ShownTable, TablePreview } from '#machines/parameter-lane.js';
import { useSetFeatureFlag } from '#flags/use-feature.js';
import { graphicsMachine } from '@taucad/viewer/machines/graphics.machine';
import type { ModelInteractionContext } from '@taucad/viewer/machines/model-interaction.machine';
import type { PartThumbnailService } from '#services/part-thumbnail.service.js';
import type { PartThumbnailState } from '@taucad/viewer/cad/part-thumbnail-state';
import { runtimeEvaluationIdSchema, runtimeRequestIdSchema } from '@taucad/runtime/types';
import { exampleId } from '@taucad/ids/testing';

const view1 = exampleId(workbenchViewIdSchema, 'view-1');
const mockViewActions = vi.hoisted(() => ({
  edit: vi.fn<(...args: unknown[]) => Promise<boolean>>(async () => true),
  remove: vi.fn<(...args: unknown[]) => Promise<boolean>>(async () => true),
}));
vi.mock('#workbench-records/view-actions.js', () => ({ useWorkbenchViewCommands: () => mockViewActions }));

// =============================================================================
// xstate/react: lightweight mock that mirrors selector(undefined) when actor is
// undefined. Used by all the selector hooks in chat-viewer / its children.
// =============================================================================

vi.mock('@xstate/react', () => ({
  useSelector: (actor: { getSnapshot: () => unknown } | undefined, selector: (state: unknown) => unknown) => {
    if (!actor) {
      return selector(undefined);
    }
    return selector(actor.getSnapshot());
  },
}));

// =============================================================================
// Project context — projectRef.send is the assertion target for the reopen flow
// =============================================================================

const mockProjectSend = vi.fn();
const mockEditorSend = vi.fn();
const mockGraphicsSend = vi.fn();
let mockGraphicsProjection: Readonly<{ artifact: Artifact | undefined; artifactKey: string | undefined }> = {
  artifact: undefined,
  artifactKey: undefined,
};
const mockGraphicsListeners = new Set<() => void>();
const subscribeGraphics = (listener: () => void): (() => void) => {
  mockGraphicsListeners.add(listener);
  return () => {
    mockGraphicsListeners.delete(listener);
  };
};
const mockGltfPresentation: { presentedKey: string | undefined; phase: string } = {
  presentedKey: undefined,
  phase: 'presented',
};
const presentPreviewSource = (artifact: Artifact, key: string): void => {
  mockGraphicsProjection = { artifact, artifactKey: key };
  mockGltfPresentation.presentedKey = key;
  for (const listener of mockGraphicsListeners) {
    listener();
  }
};
/** What the view's graphics say of the BRep table on screen. */
let mockTableGraphics: Readonly<Record<string, unknown>> = {};
let mockCaptureRendering: (() => Promise<Rendering>) | undefined;
/** The per-view commands the controls were last given. */
let mockViewFields: unknown;
let mockGeometryUnits = new Map<string, ActorRefFrom<typeof cadMachine>>();
let mockViewSettings: Record<
  string,
  {
    entryPath: string;
    graphicsSettings: GraphicsViewSettings;
    selectedKernelView?: string;
    kernelViews?: Array<{ id: string; options?: Record<string, unknown>; authoredInstance?: string }>;
  }
> = {};
let mockCameraSeed: unknown;
/** A mounted provider is what acquires the view's camera session (R8). */
let mockGraphicsProviderMounts = 0;
let mockUnitSettings: Record<string, { renderTimeout: number }> = {};
let mockFileTree: Map<string, { type: 'file' | 'dir'; name: string }>;
let mockFileContent: { kind: string; text?: string };
let mockMainEntryPath = 'main.scad';
let mockSyncStatus: {
  readonly sync: {
    readonly state: 'checking' | 'backedUp' | 'failed';
    /** A cloud open's pull: fetching is its download, applying its preparing (option C). */
    readonly pullPhase?: 'fetching' | 'applying';
    readonly online?: boolean;
  };
  /** The remote, over the default connected one: a failed remote fails a cloud open. */
  readonly remote?: Readonly<{ phase: 'connected' | 'failed' }>;
  /** The checkout's published readiness: before `materialized` the model's files are still being checked (D10, T6). */
  readonly readiness?: 'treeReady' | 'entryReady' | 'filled';
  /** A running or failed download of the model's large files. */
  readonly largeObjects?: Readonly<{
    phase: 'fetching' | 'failed';
    objects: number;
    totalObjects: number;
    bytes: number;
    totalBytes: number;
    paths: readonly string[];
  }>;
} = {
  sync: { state: 'backedUp' },
};
/** The session's file-check availability (A14), read by the stage's files pill. */
let mockSessionAvailability: 'pending' | 'slow' | 'settled' = 'settled';
const mockRevisionClientSend = vi.fn();
const mockSyncListeners = new Set<() => void>();
let mockHoveredComponentId: string | undefined;
let mockPreviewService: PartThumbnailService | undefined;
let mockPreviewEnabled = false;
let mockAreToolsRunning = false;
let mockCadViewerSecondaryPointerMode: 'component-hit' | 'suppressed';
let mockCadViewerProps:
  | {
      readonly eventPrefix?: string;
      readonly eventSource?: unknown;
      readonly gizmoContainer?: HTMLElement | string;
      readonly secondaryMouseButtonMode?: string;
      readonly artifactHash?: string;
    }
  | undefined;

const helperEntryPath = 'helper.scad';
const helperUnitId = `file:${helperEntryPath}`;
const rightRimComponentId = 'component:right-rim';
const mockArtifact = {
  mimeType: 'model/gltf-binary',
  content: new Uint8Array([0x67, 0x6c, 0x54, 0x46]),
} satisfies Artifact;
const mockRendering: Rendering = {
  success: true,
  view: 'model',
  artifact: mockArtifact,
  hash: 'test-rendering',
  requestId: runtimeRequestIdSchema.parse('test-request'),
  evaluationId: runtimeEvaluationIdSchema.parse('test-evaluation'),
  transient: false,
  issues: [],
};
function successfulEvaluation(evaluation: Evaluation): Extract<Evaluation, { success: true }> {
  if (!evaluation.success) {
    throw new Error('Expected a successful mock evaluation');
  }
  return evaluation;
}
function successfulRendering(rendering: Rendering): Extract<Rendering, { success: true }> {
  if (!rendering.success) {
    throw new Error('Expected a successful mock rendering');
  }
  return rendering;
}
const componentCapabilities = {
  canHide: true,
  canIsolate: true,
  canFocus: true,
  canAdjustOpacity: true,
  hasDrawings: false,
  hasPreciseTopology: false,
  exports: [{ fidelity: 'mesh', formats: ['glb'], available: true }],
} satisfies GeometryComponentManifest['capabilities'];

function createManifest(): GeometryComponentManifest {
  return {
    schemaVersion: 1,
    sourceFile: helperEntryPath,
    rootId: 'root',
    nodeOrder: ['root', rightRimComponentId],
    capabilities: componentCapabilities,
    nodesById: {
      root: {
        id: 'root',
        name: 'Model',
        kind: 'model',
        selector: 'root',
        childIds: [rightRimComponentId],
        depth: 0,
        path: ['Model'],
        meshNodeIndices: [],
        primitiveIndices: [],
        materialIndices: [],
        capabilities: componentCapabilities,
      },
      [rightRimComponentId]: {
        id: rightRimComponentId,
        name: 'Right Rim',
        kind: 'part',
        selector: 'node/0',
        parentId: 'root',
        childIds: [],
        depth: 1,
        path: ['Model', 'Right Rim'],
        meshNodeIndices: [0],
        primitiveIndices: [0],
        materialIndices: [0],
        ...(mockPreviewEnabled ? { primitiveRefs: [{ nodeIndex: 0, meshIndex: 0, primitiveIndex: 0 }] } : {}),
        capabilities: componentCapabilities,
      },
    },
  };
}

function createModelInteractionContext(): ModelInteractionContext {
  return {
    unitsById: {
      [helperUnitId]: {
        manifest: createManifest(),
        hoveredComponentId: mockHoveredComponentId,
        selectedComponentIds: [],
        focusedComponentId: undefined,
        hiddenComponentIds: [],
        isolatedComponentIds: [],
        opacityByComponentId: {},
      },
    },
    unitOrder: [helperUnitId],
    revision: 0,
    displayRevision: 0,
    lastInteractionSource: 'viewer',
  };
}

/** The sphere field's one slot, a WGSL name. */
const radiusSlot = 'm_radius';

/** A valid sphere field envelope, for the field branch of the viewer bridge. */
const fieldContent = createFieldRender({
  code: 'var<private> m_radius: f32;\nfn m_field(p: vec3f) -> f32 { return length(p) - m_radius; }',
  entries: { field: 'm_field' },
  uniforms: [{ name: 'm_radius', type: 'f32', pointer: '/radius', value: 10 }],
  bounds: { min: [-20, -20, -20], max: [20, 20, 20] },
  part: { id: 'sphere', name: 'Sphere' },
}).content;

type MockCadActorOptions = {
  readonly rendering?: Rendering;
  readonly latestRenderingOutcome?: 'success' | 'failure';
  readonly kernelIssues?: Map<string, KernelIssue[]>;
  readonly tags?: ReadonlyArray<'cad-loading' | 'cad-runtime-error'>;
  readonly fileManagerReady?: boolean;
  readonly runtime?: MockRuntimeDocumentFixture;
  /** `undefined` stands for an opened document whose first evaluation has not landed. */
  readonly evaluation?: Evaluation | undefined;
  readonly preview?: FieldPreview | TablePreview;
  readonly parameterLane?: ParameterLane;
};

function createMockCadActor(options: MockCadActorOptions = {}): ActorRefFrom<typeof cadMachine> {
  const rendering = 'rendering' in options ? options.rendering : mockRendering;
  const runtime = options.runtime ?? createMockRuntimeDocument();
  if (!options.runtime && rendering) {
    vi.mocked(runtime.view.rendering).mockResolvedValue({ superseded: false, rendering });
  }
  const tags = new Set(options.tags);

  return {
    getSnapshot: vi.fn(() => ({
      context: {
        entryPath: helperEntryPath,
        rendering,
        evaluation: 'evaluation' in options ? options.evaluation : runtime.evaluation,
        document: runtime.document,
        units: { length: 'mm' },
        latestRenderingOutcome: options.latestRenderingOutcome,
        kernelIssues: options.kernelIssues ?? new Map(),
        kernelClient: undefined,
        fileManagerRef: options.fileManagerReady ? {} : undefined,
        operationTimeout: defaultOperationTimeout,
        activeKernelId: undefined,
        capabilities: undefined,
        preview: options.preview,
        parameterLane: options.parameterLane ?? emptyParameterLane,
        gpuIssues: [],
      },
      matches: (state: string) => state === 'rendering' && tags.has('cad-loading'),
      hasTag: (tag: string) => tags.has(tag as 'cad-loading' | 'cad-runtime-error'),
    })),
    send: vi.fn(),
    subscribe: vi.fn(() => ({ unsubscribe: vi.fn() })),
    on: vi.fn(() => ({ unsubscribe: vi.fn() })),
    id: 'cad-test-helper-scad',
  } as unknown as ActorRefFrom<typeof cadMachine>;
}

function fireCanvasPointerMove(
  element: HTMLElement,
  coordinates: { readonly clientX: number; readonly clientY: number },
): void {
  fireEvent(
    element,
    new MouseEvent('pointermove', {
      bubbles: true,
      cancelable: true,
      clientX: coordinates.clientX,
      clientY: coordinates.clientY,
    }),
  );
}

function fireCanvasPointerEvent(
  element: HTMLElement,
  type: 'pointerdown' | 'pointermove' | 'pointerup',
  options: {
    readonly button?: number;
    readonly pointerId?: number;
    readonly clientX: number;
    readonly clientY: number;
  },
): MouseEvent {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: options.button ?? 0,
    clientX: options.clientX,
    clientY: options.clientY,
  });
  Object.defineProperty(event, 'pointerId', { value: options.pointerId ?? 1 });
  fireEvent(element, event);
  return event;
}

function fireInspectableContextMenu(element: HTMLElement): MouseEvent {
  const event = new MouseEvent('contextmenu', {
    bubbles: true,
    cancelable: true,
  });
  fireEvent(element, event);
  return event;
}

const mockGraphicsActor = {
  getSnapshot: vi.fn(() => ({
    context: {
      enableSurfaces: true,
      enableLines: true,
      enableGizmo: true,
      enableGrid: true,
      enableAxes: true,
      enableMatcap: false,
      upDirection: 'z',
      cameraFovAngle: 45,
      measurements: [],
      units: undefined,
      // The shared part menu reads the presented unit and its interaction state from the actor itself.
      modelInteractionUnitId: helperUnitId,
      modelInteractionRef: {
        getSnapshot: () => ({ context: createModelInteractionContext() }),
        subscribe: () => ({ unsubscribe: () => undefined }),
      },
      artifactKey: mockGraphicsProjection.artifactKey,
    },
  })),
  send: mockGraphicsSend,
  subscribe: vi.fn(() => ({ unsubscribe: vi.fn() })),
  on: vi.fn(() => ({ unsubscribe: vi.fn() })),
} as unknown as ActorRefFrom<typeof graphicsMachine>;

const mockViewGraphics = new Map([['view-1', mockGraphicsActor]]);

vi.mock('#hooks/use-project.js', () => ({
  useProject: () => ({
    routeKey: 'project-1',
    projectRef: {
      getSnapshot: vi.fn(() => ({ context: {} })),
      subscribe: vi.fn(() => ({ unsubscribe: vi.fn() })),
      on: vi.fn(() => ({ unsubscribe: vi.fn() })),
      send: mockProjectSend,
    },
    editorRef: {
      getSnapshot: vi.fn(() => ({ context: { viewSettings: mockViewSettings, unitSettings: mockUnitSettings } })),
      subscribe: vi.fn(() => ({ unsubscribe: vi.fn() })),
      on: vi.fn(() => ({ unsubscribe: vi.fn() })),
      send: mockEditorSend,
    },
    viewGraphics: mockViewGraphics,
    viewRecords: new Map(
      Object.entries(mockViewSettings).map(([id, settings]) => [
        id,
        workbenchRecords.view.schema.parse({
          version: 1,
          entryPath: settings.entryPath,
          fieldOfView: settings.graphicsSettings.cameraFovAngle,
          selectedKernelView: settings.selectedKernelView,
          kernelViews: settings.kernelViews,
          ...(settings.graphicsSettings.cameraView
            ? { camera: { kind: 'pose', ...settings.graphicsSettings.cameraView } }
            : {}),
        }),
      ]),
    ),
    entriesRecord: { version: 1, entries: mockUnitSettings },
    setViewEntryPath: vi.fn(),
    geometryUnits: mockGeometryUnits,
    mainEntryPath: mockMainEntryPath,
  }),
}));

vi.mock('#providers/part-thumbnail-provider.js', () => ({
  useOptionalPartThumbnailService: () => mockPreviewService,
}));

const mockCanonicalPartPreviews = vi.hoisted(() =>
  vi.fn(async () => ({ previews: [{ key: 'preview-key' }], visualKey: 'preview-key' })),
);
vi.mock('#services/part-thumbnail-visual.js', () => ({
  canonicalPartPreviews: mockCanonicalPartPreviews,
  sourceGlbDigest: async () => 'sha256:viewer-preview',
}));

vi.mock('#hooks/use-cloud-projects.js', () => ({
  useTauCloudIntent: () => (mockSyncStatus.sync.state === 'checking' ? 'open' : undefined),
}));
/** Whether this account may open the cloud project; `false` is the sign-in failure. */
let mockCanOpenCloudProject = true;
vi.mock('#lib/tau-cloud-intent.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  canOpenCloudProject: () => mockCanOpenCloudProject,
}));

vi.mock('#hooks/use-sessions.js', () => ({
  useSessions: () => ({
    getSnapshot: () => ({
      context: {
        status: { 'project-1': { availability: mockSessionAvailability } },
      },
    }),
    subscribe: () => ({ unsubscribe: () => undefined }),
  }),
}));

const mockSyncNow = vi.fn();
const mockConnectRemote = vi.fn();
vi.mock('#hooks/use-revision-status.js', () => {
  const mocked = {
    useRevisionCommands: () => ({ connectRemote: mockConnectRemote, syncNow: mockSyncNow }),
    useRevisionClient: () => ({ send: mockRevisionClientSend }),
    useRevisionStatus: () => ({
      remote: { phase: 'connected' },
      ...useSyncExternalStore(
        (listener) => {
          mockSyncListeners.add(listener);
          return () => mockSyncListeners.delete(listener);
        },
        () => mockSyncStatus,
      ),
    }),
  };
  return {
    ...mocked,
    /* A facet reads the projection the stand-in returns. */
    useRevisionStatusFacet: <Facet,>(select: (status: ReturnType<typeof mocked.useRevisionStatus>) => Facet): Facet =>
      select(mocked.useRevisionStatus()),
  };
});

// =============================================================================
// File tree / file content — surface a real file so we don't hit the missing /
// directory placeholder branches
// =============================================================================

vi.mock('@taucad/files-ui/hooks/use-file-tree', () => ({
  useFileTreeSelector: <T,>(select: (tree: typeof mockFileTree) => T): T => select(mockFileTree),
}));

vi.mock('@taucad/files-ui/hooks/use-file-content', () => ({
  useFileContent: () => mockFileContent,
}));

// =============================================================================
// Children that aren't relevant to the overlay assertion
// =============================================================================

vi.mock('@taucad/viewer/cad/cad-viewer', () => ({
  CadViewer: ({
    eventPrefix,
    eventSource,
    gizmoContainer,
    onModelComponentSecondaryPointerCandidate,
    secondaryMouseButtonMode,
    artifactHash,
    artifact,
  }: {
    readonly eventPrefix?: string;
    readonly eventSource?: unknown;
    readonly gizmoContainer?: HTMLElement | string;
    readonly onModelComponentSecondaryPointerCandidate?: (
      target: { readonly unitId: string; readonly componentId: string } | undefined,
    ) => void;
    readonly secondaryMouseButtonMode?: string;
    readonly artifactHash?: string;
    readonly artifact?: Artifact;
  }) => {
    mockCadViewerProps = { eventPrefix, eventSource, gizmoContainer, secondaryMouseButtonMode, artifactHash };

    return (
      <div
        data-testid='cad-viewer-canvas'
        data-artifact={artifact?.mimeType}
        onPointerDown={(event) => {
          if (event.button !== 2) {
            return;
          }

          onModelComponentSecondaryPointerCandidate?.(
            mockCadViewerSecondaryPointerMode === 'suppressed'
              ? undefined
              : { unitId: helperUnitId, componentId: rightRimComponentId },
          );
        }}
      />
    );
  },
}));

vi.mock('@taucad/files-ui/components/files/file-selector', () => ({
  FileSelector: ({ onSelect }: { readonly onSelect: (path: string) => void }) => (
    <button
      type='button'
      data-testid='file-selector'
      onClick={() => {
        onSelect('other.scad');
      }}
    >
      Select another file
    </button>
  ),
}));

// The issues list opens for a view notice; this stand-in shows the notice as the real list does.
vi.mock('#routes/w.$workspace.$project/chat-stack-trace.js', () => ({
  ViewerIssues: ({
    notice,
    children,
  }: {
    readonly notice?: { message: string; actionLabel: string; onAct: () => void };
    readonly children: (parts: { segment: React.ReactNode; list: React.ReactNode }) => React.ReactNode;
  }): React.ReactNode =>
    children({
      segment: <span data-testid='chat-stack-trace' />,
      list: notice ? (
        <div role='alert'>
          {notice.message}
          <button type='button' onClick={notice.onAct}>
            {notice.actionLabel}
          </button>
        </div>
      ) : null,
    }),
}));

vi.mock('#routes/w.$workspace.$project/chat-viewer-status.js', () => ({
  ChatViewerStatus: () => <span data-testid='chat-viewer-status' />,
}));

vi.mock('#routes/w.$workspace.$project/chat-viewer-controls.js', () => ({
  ChatViewerControls: ({
    captureRendering,
    leading,
    aboveControls,
    mobileAction,
    viewFields,
  }: {
    viewFields?: unknown;
    captureRendering: () => Promise<Rendering>;
    leading?: React.ReactNode;
    aboveControls?: React.ReactNode;
    mobileAction?: React.ReactNode;
  }) => {
    mockCaptureRendering = captureRendering;
    mockViewFields = viewFields;
    return (
      <div role='group' aria-label='Viewer controls'>
        {aboveControls}
        {leading}
        {mobileAction}
      </div>
    );
  },
}));

vi.mock('#components/cad/ar-button.js', () => ({
  ArButton: () => <button type='button' aria-label='View in your space' />,
}));

// `use-graphics` drags in three.js via screenshot/camera capability machines, so
// stub the provider/hooks to avoid loading three under jsdom.
vi.mock('@taucad/viewer/hooks/use-graphics', async () => {
  const { createContext, useContext } = await import('react');
  /* The provider's graphics actor, `undefined` while the view has none yet, as the real provider presents it. */
  const ProvidedGraphics = createContext<unknown>(undefined);
  /* One array, so a selector over the committed cuts reads a stable snapshot. */
  const noCommittedCuts: never[] = [];
  /* One object, as the real graphics context keeps it: the hover badge sizes a board trace in these units. */
  const displayUnits = { length: { symbol: 'mm', metersPerUnit: 1e-3, system: 'si' } };
  const useMockGraphicsSelector = (
    selector: (state: { context: Record<string, unknown> }) => unknown,
    isPresent = true,
    fallback?: unknown,
  ): unknown => {
    const selectSnapshot = () =>
      isPresent
        ? selector({
            context: {
              enableSurfaces: true,
              enableLines: true,
              enableGizmo: true,
              enableGrid: true,
              enableAxes: true,
              enableMatcap: false,
              upDirection: 'z',
              isSectionViewActive: mockAreToolsRunning,
              committedSectionCuts: noCommittedCuts,
              isMeasureActive: mockAreToolsRunning,
              measurements: [],
              artifact: mockGraphicsProjection.artifact,
              artifactKey: mockGraphicsProjection.artifactKey,
              gltfPresentation: mockGltfPresentation,
              displayUnits,
              ...mockTableGraphics,
            },
          })
        : fallback;
    return useSyncExternalStore(subscribeGraphics, selectSnapshot, selectSnapshot);
  };
  return {
    GraphicsProvider: ({
      children,
      seed,
      graphicsRef,
    }: {
      children: React.ReactNode;
      seed?: unknown;
      graphicsRef: unknown;
    }) => {
      mockCameraSeed = seed;
      mockGraphicsProviderMounts += 1;
      return (
        <div>
          <ProvidedGraphics.Provider value={graphicsRef}>{children}</ProvidedGraphics.Provider>
        </div>
      );
    },
    useGraphics: () => mockGraphicsActor,
    useOptionalGraphics: () => useContext(ProvidedGraphics),
    useGraphicsSelector: (selector: (state: { context: Record<string, unknown> }) => unknown) =>
      useMockGraphicsSelector(selector),
    useOptionalGraphicsSelector: (
      selector: (state: { context: Record<string, unknown> }) => unknown,
      fallback: unknown,
    ) => useMockGraphicsSelector(selector, useContext(ProvidedGraphics) !== undefined, fallback),
    useModelInteractionSelector: (selector: (state: { context: ModelInteractionContext }) => unknown) =>
      selector({ context: createModelInteractionContext() }),
    useKinematicsSelector: (
      selector: (state: { context: { unitsById: Record<string, never>; revision: number } }) => unknown,
    ) => selector({ context: { unitsById: {}, revision: 0 } }),
  };
});

const { ChatViewer } = await import('./chat-viewer.js');

const mockPanelApi = {
  setTitle: vi.fn(),
  updateParameters: vi.fn(),
} as unknown as DockviewPanelApi;

const renderViewer = (ui: React.ReactElement): ReturnType<typeof render> =>
  render(ui, {
    wrapper: ({ children }) => (
      <MemoryRouter>
        <KeyboardProvider>
          <TooltipProvider>{children}</TooltipProvider>
        </KeyboardProvider>
      </MemoryRouter>
    ),
  });

describe('ChatViewer reopen-renderer overlay', () => {
  let getBoundingClientRectSpy: MockInstance<typeof HTMLElement.prototype.getBoundingClientRect> | undefined;

  beforeEach(() => {
    mockProjectSend.mockClear();
    mockEditorSend.mockClear();
    mockGraphicsSend.mockClear();
    mockGraphicsProjection = { artifact: mockRendering.artifact, artifactKey: mockRendering.hash };
    mockGltfPresentation.presentedKey = undefined;
    mockGraphicsSend.mockImplementation((event: { type: string; artifact?: Artifact; hash?: string }) => {
      if (event.type !== 'updateArtifact' && event.type !== 'clearArtifact') {
        return;
      }
      const next =
        event.type === 'clearArtifact'
          ? { artifact: undefined, artifactKey: undefined }
          : { artifact: event.artifact, artifactKey: event.hash };
      if (
        next.artifact === mockGraphicsProjection.artifact &&
        next.artifactKey === mockGraphicsProjection.artifactKey
      ) {
        return;
      }
      mockGraphicsProjection = next;
      for (const listener of mockGraphicsListeners) {
        listener();
      }
    });
    mockCaptureRendering = undefined;
    mockViewActions.edit.mockClear();
    mockViewActions.remove.mockClear();
    mockGeometryUnits = new Map();
    mockViewSettings = {};
    mockCameraSeed = undefined;
    mockGraphicsProviderMounts = 0;
    mockFileTree = new Map([[helperEntryPath, { type: 'file', name: helperEntryPath }]]);
    mockFileContent = { kind: 'text', text: 'cube();' };
    mockMainEntryPath = 'main.scad';
    mockSyncStatus = { sync: { state: 'backedUp' } };
    mockSyncListeners.clear();
    mockSessionAvailability = 'settled';
    mockRevisionClientSend.mockClear();
    mockUnitSettings = {};
    mockHoveredComponentId = undefined;
    mockPreviewService = undefined;
    mockPreviewEnabled = false;
    mockCanonicalPartPreviews.mockReset();
    mockCanonicalPartPreviews.mockImplementation(async () => ({
      previews: [{ key: 'preview-key' }],
      visualKey: 'preview-key',
    }));
    mockAreToolsRunning = false;
    mockCadViewerSecondaryPointerMode = 'component-hit';
    mockCadViewerProps = undefined;
    mockViewGraphics.set('view-1', mockGraphicsActor);
    vi.mocked(mockPanelApi.updateParameters).mockClear();
    vi.mocked(mockPanelApi.setTitle).mockClear();
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      callback(0);
      return 0;
    });
    getBoundingClientRectSpy = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(10, 20, 500, 300));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    getBoundingClientRectSpy?.mockRestore();
    getBoundingClientRectSpy = undefined;
  });

  it('opens, captures and closes the saved named projection without changing the CAD document', async () => {
    const runtime = createMockRuntimeDocument();
    const drawing: Rendering = {
      ...runtime.rendering,
      success: true,
      view: 'drawing',
      instance: 'sheet-1',
      artifact: { mimeType: 'image/svg+xml', content: '<svg/>' },
      hash: 'drawing',
    };
    vi.mocked(runtime.view.rendering).mockResolvedValue({ superseded: false, rendering: drawing });
    const evaluation: Evaluation = {
      ...successfulEvaluation(runtime.evaluation),
      success: true,
      views: [
        { id: 'model', title: 'Model', mimeType: 'model/gltf-binary' },
        { id: 'drawing', title: 'Drawing', mimeType: 'image/svg+xml' },
      ],
    };
    mockViewSettings = {
      'view-1': {
        entryPath: helperEntryPath,
        graphicsSettings: defaultGraphicsSettings,
        selectedKernelView: 'drawing',
        kernelViews: [{ id: 'drawing', options: { quality: 'high' }, authoredInstance: 'sheet-1' }],
      },
    };
    mockGeometryUnits.set(helperEntryPath, createMockCadActor({ runtime, evaluation, rendering: undefined }));

    const viewer = renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    expect(runtime.viewSpy).toHaveBeenCalledWith('drawing', {
      options: { quality: 'high' },
      instance: 'sheet-1',
    });
    expect(runtime.document.update).not.toHaveBeenCalled();
    expect(runtime.document.close).not.toHaveBeenCalled();
    await expect(mockCaptureRendering?.()).resolves.toBe(drawing);
    const pending = Promise.withResolvers<ViewUpdateOutcome>();
    vi.mocked(runtime.view.rendering).mockReturnValueOnce(pending.promise);
    const capture = mockCaptureRendering?.();
    mockViewSettings['view-1'] = { ...mockViewSettings['view-1']!, selectedKernelView: 'model' };
    viewer.rerender(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);
    pending.resolve({ superseded: false, rendering: drawing });
    await expect(capture).rejects.toThrow('The selected view changed during capture.');
    viewer.unmount();
    expect(runtime.view.close).toHaveBeenCalledTimes(2);
    expect(runtime.document.close).not.toHaveBeenCalled();
  });

  it('should refuse to capture a parameter preview, and capture again once the parameter is released', async () => {
    const preview: TablePreview = {
      hash: 'table',
      content: new Uint8Array(),
      plan: { lane: 'program', slots: new Float64Array(), outputs: new Float64Array(), moved: [] },
      parameters: { width: 45 },
      isKernelFree: false,
    };
    const parameterLane = {
      ...emptyParameterLane,
      shown: { 'view-1': { content: preview.content } as unknown as ShownTable },
    };
    const runtime = createMockRuntimeDocument();
    const actor = createMockCadActor({ preview, parameterLane, runtime });
    mockGeometryUnits.set(helperEntryPath, actor);
    const viewer = renderViewer(
      <ChatViewer viewId={workbenchViewIdSchema.parse('view-1')} entryPath={helperEntryPath} panelApi={mockPanelApi} />,
    );
    await expect(mockCaptureRendering?.()).rejects.toThrow('This view shows a parameter preview.');

    // A released value's capture waits for its build, which is the committed one.
    const dragging = actor.getSnapshot();
    vi.mocked(actor.getSnapshot).mockReturnValue({
      ...dragging,
      context: { ...dragging.context, preview: { ...preview, isReleased: true } },
    } as typeof dragging);
    // The selector mock delivers no store notification; a draft for another kernel view re-renders the pane instead.
    act(() => {
      setLiveViewOptions(workbenchViewIdSchema.parse('view-1'), { viewId: 'drawing', options: {} });
    });
    const built = Promise.withResolvers<ViewUpdateOutcome>();
    vi.mocked(runtime.view.rendering).mockReturnValue(built.promise);
    const onCaptured = vi.fn();
    const capture = (async (): Promise<void> => {
      onCaptured(await mockCaptureRendering!());
    })();
    // Longer than any step of a capture that does not wait: it settles in microtasks.
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    expect(runtime.view.rendering).toHaveBeenCalled();
    expect(onCaptured).not.toHaveBeenCalled();
    const committed: Rendering = {
      ...mockRendering,
      evaluationId: runtimeEvaluationIdSchema.parse('committed'),
      hash: 'committed',
    };
    built.resolve({ superseded: false, rendering: committed });
    await capture;
    expect(onCaptured).toHaveBeenCalledExactlyOnceWith(committed);
    act(() => {
      setLiveViewOptions(workbenchViewIdSchema.parse('view-1'), undefined);
    });
    viewer.unmount();
  });

  it('should refuse to capture an estimate between two builds, also once its value is committed', async () => {
    const preview: TablePreview = {
      hash: 'table',
      content: new Uint8Array(),
      plan: { lane: 'program', slots: new Float64Array(), outputs: new Float64Array(), moved: [] },
      outputs: [],
      parameters: { width: 45 },
      isKernelFree: true,
      isReleased: true,
    };
    const parameterLane = {
      ...emptyParameterLane,
      shown: { 'view-1': { content: preview.content } as unknown as ShownTable },
    };
    const runtime = createMockRuntimeDocument();
    mockGeometryUnits.set(helperEntryPath, createMockCadActor({ preview, parameterLane, runtime }));
    const viewer = renderViewer(
      <ChatViewer viewId={workbenchViewIdSchema.parse('view-1')} entryPath={helperEntryPath} panelApi={mockPanelApi} />,
    );
    await expect(mockCaptureRendering?.()).rejects.toThrow('This view shows a parameter preview.');
    viewer.unmount();
  });

  it('should mark a table that shows a parameter preview until the built model is on screen, with the lane on', () => {
    const table: Rendering = {
      ...mockRendering,
      success: true,
      artifact: {
        mimeType: 'model/vnd.tau.brep-table',
        content: new Uint8Array([...new TextEncoder().encode('TFT1'), 1, ...Array.from({ length: 11 }, () => 0)]),
      },
      hash: 'table',
    };
    const preview: TablePreview = {
      hash: 'table',
      content: new Uint8Array(),
      plan: { lane: 'program', slots: new Float64Array(), outputs: new Float64Array(), moved: [] },
      parameters: { width: 45 },
      isKernelFree: false,
      isReleased: true,
    };
    const laneWith = (viewer: string): ParameterLane => ({
      ...emptyParameterLane,
      shown: { [viewer]: { content: preview.content } as unknown as ShownTable },
    });
    const parameterLane = laneWith('view-1');
    const { result: setFlag } = renderHook(() => useSetFeatureFlag());
    const renderPane = (options: MockCadActorOptions): (() => void) => {
      const runtime = createMockRuntimeDocument();
      mockGeometryUnits.set(helperEntryPath, createMockCadActor({ ...options, runtime }));
      const viewer = renderViewer(
        <ChatViewer
          viewId={workbenchViewIdSchema.parse('view-1')}
          entryPath={helperEntryPath}
          panelApi={mockPanelApi}
        />,
      );
      // Only what the document's own view drew takes part in the lane.
      act(() => {
        runtime.emitRendered(options.rendering ?? mockRendering);
      });
      return viewer.unmount;
    };
    let unmount = renderPane({ rendering: table, preview, parameterLane });
    expect(screen.queryByText('Unconfirmed preview')).not.toBeInTheDocument();
    unmount();

    act(() => {
      setFlag.current('parameterLane', true);
    });
    try {
      // Released, and still a preview: the kernel's table is not on screen yet.
      unmount = renderPane({ rendering: table, preview, parameterLane });
      expect(screen.queryByText('Unconfirmed preview')).toBeInTheDocument();
      unmount();
      // Words of its own make it an estimate between two of the kernel's answers.
      unmount = renderPane({ rendering: table, preview: { ...preview, outputs: [] }, parameterLane });
      expect(screen.queryByText('Approximate preview')).toBeInTheDocument();
      expect(screen.queryByText('Unconfirmed preview')).not.toBeInTheDocument();
      unmount();
      // The built table is on this pane's screen, and not yet on the one's beside it.
      unmount = renderPane({ rendering: table, preview, parameterLane: laneWith('view-2') });
      expect(screen.queryByText('Unconfirmed preview')).not.toBeInTheDocument();
      unmount();
      // The mesh view beside it shows the last build.
      unmount = renderPane({ preview, parameterLane: laneWith('view-2') });
      expect(screen.queryByText('Unconfirmed preview')).not.toBeInTheDocument();
      unmount();
    } finally {
      act(() => {
        setFlag.current('parameterLane', false);
      });
    }
  });

  it('should tell its unit which table is on screen until its view fails, and of a mesh what it always did', () => {
    const table: Rendering = {
      ...mockRendering,
      success: true,
      artifact: {
        mimeType: 'model/vnd.tau.brep-table',
        content: new Uint8Array([...new TextEncoder().encode('TFT1'), 1, ...Array.from({ length: 11 }, () => 0)]),
      },
      hash: 'table',
    };
    const snapshot = { hasTag: () => true, context: { backend: 'webgpu' } };
    mockTableGraphics = {
      brepTablePresentedKey: 'table',
      brepTablePresentedModel: {},
      canvas: { ref: { getSnapshot: () => snapshot, subscribe: () => ({ unsubscribe: () => undefined }) } },
    };
    const sentOf = (rendering: Rendering, isFailing = false): unknown[] => {
      const runtime = createMockRuntimeDocument();
      const actor = createMockCadActor({ rendering, runtime });
      mockGeometryUnits.set(helperEntryPath, actor);
      const viewer = renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);
      act(() => {
        runtime.emitRendered(rendering);
      });
      if (isFailing) {
        act(() => {
          runtime.emitViewStatus('error');
        });
      }
      viewer.unmount();
      return vi.mocked(actor.send).mock.calls.map(([event]) => event);
    };
    const lines = { type: 'setViewerEdges', viewerId: view1, shown: true };
    const closed = { ...lines, shown: undefined };
    try {
      expect(sentOf(table)).toEqual([lines, { ...lines, shownTable: 'test-evaluation' }, closed]);
      // No drag waits for a view that failed, although the last table is still drawn.
      expect(sentOf(table, true)).toEqual([lines, { ...lines, shownTable: 'test-evaluation' }, lines, closed]);
      expect(sentOf(mockRendering)).toEqual([lines, closed]);
    } finally {
      mockTableGraphics = {};
    }
  });

  it('should open the pane view once, under the offered view, when the first evaluation lands', () => {
    const runtime = createMockRuntimeDocument();
    const actor = createMockCadActor({ runtime, evaluation: undefined, rendering: undefined });
    mockGeometryUnits.set(helperEntryPath, actor);
    const viewer = renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    // The document is open and evaluating: no offer is known yet, so no view is opened to be replaced later.
    expect(runtime.viewSpy).not.toHaveBeenCalled();

    const opening = actor.getSnapshot();
    vi.mocked(actor.getSnapshot).mockReturnValue({
      ...opening,
      context: { ...opening.context, evaluation: runtime.evaluation },
    } as typeof opening);
    // The selector mock delivers no store notification; a draft for another kernel view re-renders the pane instead.
    act(() => {
      setLiveViewOptions(view1, { viewId: 'drawing', options: {} });
    });

    expect(runtime.viewSpy).toHaveBeenCalledTimes(1);
    expect(runtime.viewSpy).toHaveBeenCalledWith('model', expect.objectContaining({ options: {} }));
    expect(runtime.view.close).not.toHaveBeenCalled();
    act(() => {
      setLiveViewOptions(view1, undefined);
    });
    viewer.unmount();
    expect(runtime.view.close).toHaveBeenCalledTimes(1);
  });

  it('re-renders the view from the options panel live draft before the record saves it', () => {
    const runtime = createMockRuntimeDocument();
    const evaluation: Evaluation = {
      ...successfulEvaluation(runtime.evaluation),
      views: [{ id: 'model', title: 'Model', mimeType: 'model/gltf-binary' }],
    };
    mockViewSettings = { 'view-1': { entryPath: helperEntryPath, graphicsSettings: defaultGraphicsSettings } };
    mockGeometryUnits.set(helperEntryPath, createMockCadActor({ runtime, evaluation, rendering: undefined }));
    const viewer = renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);
    const coarse = { tessellation: { linearTolerance: 0.02, angularTolerance: 80 } };

    // Each panel edit re-renders at once, with no record write in between.
    act(() => {
      setLiveViewOptions(view1, { viewId: 'model', options: coarse });
    });
    expect(runtime.viewSpy).toHaveBeenLastCalledWith('model', { options: coarse });
    act(() => {
      setLiveViewOptions(view1, {
        viewId: 'model',
        options: { tessellation: { ...coarse.tessellation, angularTolerance: 5 } },
      });
    });
    expect(runtime.viewSpy).toHaveBeenLastCalledWith('model', {
      options: { tessellation: { linearTolerance: 0.02, angularTolerance: 5 } },
    });
    const calls = runtime.viewSpy.mock.calls.length;

    // Until the record holds the draft, a re-render keeps the draft: no step back to the older record's options.
    act(() => {
      setLiveViewOptions(view1, {
        viewId: 'model',
        options: { tessellation: { linearTolerance: 0.02, angularTolerance: 5 } },
      });
    });
    expect(getLiveViewOptions(view1)?.options).toEqual({
      tessellation: { linearTolerance: 0.02, angularTolerance: 5 },
    });
    expect(runtime.viewSpy).toHaveBeenCalledTimes(calls);

    // The record catches up and the draft yields by itself: the same options keep the same subscription.
    mockViewSettings = {
      'view-1': {
        entryPath: helperEntryPath,
        graphicsSettings: defaultGraphicsSettings,
        kernelViews: [{ id: 'model', options: { tessellation: { angularTolerance: 5, linearTolerance: 0.02 } } }],
      },
    };
    // The project mock delivers no context update; re-sending the same draft re-renders the pane as the watcher would.
    act(() => {
      setLiveViewOptions(view1, {
        viewId: 'model',
        options: { tessellation: { linearTolerance: 0.02, angularTolerance: 5 } },
      });
    });
    expect(getLiveViewOptions(view1)).toBeUndefined();
    expect(runtime.viewSpy).toHaveBeenCalledTimes(calls);

    // A draft for another kernel view leaves this one alone.
    act(() => {
      setLiveViewOptions(view1, { viewId: 'drawing', options: { scale: 2 } });
    });
    expect(runtime.viewSpy).toHaveBeenCalledTimes(calls);
    act(() => {
      setLiveViewOptions(view1, undefined);
    });
    viewer.unmount();
  });

  it('switches a focused pane with digit keys but ignores editing controls', () => {
    const runtime = createMockRuntimeDocument();
    mockGeometryUnits.set(
      helperEntryPath,
      createMockCadActor({
        runtime,
        evaluation: {
          ...successfulEvaluation(runtime.evaluation),
          views: [
            { id: 'model', title: 'Model', mimeType: 'model/gltf-binary' },
            { id: 'drawing', title: 'Drawing', mimeType: 'image/svg+xml' },
          ],
        },
      }),
    );
    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    const pane = screen.getByTestId('chat-viewer-layout');
    expect(screen.getByRole('button', { name: 'View: Model' })).toBeInTheDocument();
    const canvas = screen.getByRole('application', { name: 'CAD canvas' });
    canvas.focus();
    fireEvent.keyDown(canvas, { key: '2' });
    expect(mockViewActions.edit).toHaveBeenCalledWith('view-1', expect.any(Function));
    const change = mockViewActions.edit.mock.lastCall?.[1] as (record: undefined) => { selectedKernelView?: string };
    expect(change(undefined).selectedKernelView).toBe('drawing');

    mockViewActions.edit.mockClear();
    const input = document.createElement('input');
    pane.append(input);
    input.focus();
    fireEvent.keyDown(input, { key: '1' });
    expect(mockViewActions.edit).not.toHaveBeenCalled();
    fireEvent.keyDown(canvas, { key: '2', isComposing: true });
    expect(mockViewActions.edit).not.toHaveBeenCalled();
  });

  it('keeps the prior picture through a pending and failed named-view switch', () => {
    const runtime = createMockRuntimeDocument();
    vi.mocked(runtime.view.rendering).mockImplementation(
      async () =>
        new Promise(() => {
          /* Pending replacement. */
        }),
    );
    const evaluation: Evaluation = {
      ...successfulEvaluation(runtime.evaluation),
      success: true,
      views: [
        { id: 'model', title: 'Model', mimeType: 'model/gltf-binary' },
        { id: 'drawing', title: 'Drawing', mimeType: 'image/svg+xml' },
        { id: 'pcb', title: 'PCB', mimeType: 'image/svg+xml' },
      ],
    };
    mockViewSettings = {
      'view-1': {
        entryPath: helperEntryPath,
        graphicsSettings: defaultGraphicsSettings,
        selectedKernelView: 'drawing',
      },
    };
    mockGeometryUnits.set(helperEntryPath, createMockCadActor({ runtime, evaluation, rendering: undefined }));
    const pane = renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);
    act(() => {
      runtime.emitRendered({ ...successfulRendering(runtime.rendering), hash: 'drawing-picture', view: 'drawing' });
    });
    expect(mockCadViewerProps?.artifactHash).toBe('drawing-picture');

    mockViewSettings = {
      'view-1': { entryPath: helperEntryPath, graphicsSettings: defaultGraphicsSettings, selectedKernelView: 'pcb' },
    };
    pane.rerender(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} profile='shared' />);
    expect(screen.queryByRole('button', { name: /^View:/ })).not.toBeInTheDocument();
    expect(runtime.viewSpy).toHaveBeenLastCalledWith('pcb', { options: {} });
    expect(mockCadViewerProps?.artifactHash).toBe('drawing-picture');
    act(() => {
      runtime.emitViewStatus('error');
    });
    expect(screen.getByRole('alert')).toHaveTextContent('The selected view is unavailable.');
    act(() => {
      runtime.emitRendered({
        success: false,
        requestId: runtimeRequestIdSchema.parse('pcb-failed'),
        evaluationId: evaluation.id,
        transient: false,
        issues: [{ message: 'PCB render failed', code: 'RUNTIME', type: 'runtime', severity: 'error' }],
      });
      runtime.emitViewStatus('error');
    });
    expect(screen.getByRole('alert')).toHaveTextContent('PCB render failed');
    expect(mockCadViewerProps?.artifactHash).toBe('drawing-picture');
    pane.unmount();
  });

  it('leaves a failed evaluation to the Issues card instead of a view alert', () => {
    const runtime = createMockRuntimeDocument();
    const issue = { message: 'Compile failed', code: 'RUNTIME', type: 'runtime', severity: 'error' } as const;
    const evaluation: Evaluation = {
      id: runtimeEvaluationIdSchema.parse('failed-evaluation'),
      success: false,
      transient: false,
      issues: [issue],
    };
    mockGeometryUnits.set(helperEntryPath, createMockCadActor({ runtime, evaluation, rendering: undefined }));
    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    act(() => {
      runtime.emitRendered({
        success: false,
        requestId: runtimeRequestIdSchema.parse('default-failed'),
        evaluationId: evaluation.id,
        transient: false,
        issues: [issue],
      });
      runtime.emitViewStatus('error');
    });

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Use default view' })).not.toBeInTheDocument();
  });

  it('preserves an unavailable saved projection until the user explicitly recovers', () => {
    const runtime = createMockRuntimeDocument();
    mockViewSettings = {
      'view-1': {
        entryPath: helperEntryPath,
        graphicsSettings: defaultGraphicsSettings,
        selectedKernelView: 'missing-drawing',
      },
    };
    mockGeometryUnits.set(helperEntryPath, createMockCadActor({ runtime }));

    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    expect(screen.getByRole('alert')).toHaveTextContent('Saved view “missing-drawing” is unavailable');
    expect(runtime.viewSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId('cad-viewer-canvas')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Use default view' }));
    expect(mockViewActions.edit).toHaveBeenCalledWith('view-1', expect.any(Function));
  });

  it('clears the displayed picture when an evaluation succeeds with no views', () => {
    const runtime = createMockRuntimeDocument();
    mockGeometryUnits.set(
      helperEntryPath,
      createMockCadActor({
        runtime,
        evaluation: { ...successfulEvaluation(runtime.evaluation), views: [] },
        rendering: mockRendering,
      }),
    );

    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    expect(screen.getByTestId('cad-viewer-canvas')).toBeInTheDocument();
    expect(runtime.viewSpy).not.toHaveBeenCalled();
  });

  it('should send a field’s drag sample to graphics as a preview of the artifact it sent once', async () => {
    const runtime = createMockRuntimeDocument();
    const fieldRendering: Rendering = {
      ...mockRendering,
      artifact: { mimeType: 'model/vnd.tau.field+json', content: fieldContent },
      hash: 'sphere-10',
    };
    vi.mocked(runtime.view.rendering).mockResolvedValue({ superseded: false, rendering: fieldRendering });
    mockGeometryUnits.set(
      helperEntryPath,
      createMockCadActor({
        runtime,
        rendering: fieldRendering,
        preview: { hash: 'sphere-10', values: { [radiusSlot]: 12 } },
      }),
    );

    const { rerender } = renderViewer(
      <ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    rerender(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    expect(mockGraphicsSend).toHaveBeenCalledWith({
      type: 'fieldPreviewSampled',
      preview: { key: 'sphere-10', values: { [radiusSlot]: 12 } },
    });
    const sent = mockGraphicsSend.mock.calls.filter(
      ([event]) => (event as { type: string; hash?: string }).type === 'updateArtifact',
    );
    expect(sent.map(([event]) => (event as { hash: string }).hash)).toEqual(['sphere-10']);
  });

  it('presents a successful Replicad empty GLB offer as an accessible empty model', async () => {
    const runtime = createMockRuntimeDocument();
    const emptyRendering: Rendering = {
      ...mockRendering,
      artifact: { mimeType: 'model/gltf-binary', content: createEmptyGlb() },
      hash: 'empty-model',
    };
    vi.mocked(runtime.view.rendering).mockResolvedValue({ superseded: false, rendering: emptyRendering });
    mockGeometryUnits.set(helperEntryPath, createMockCadActor({ runtime, rendering: emptyRendering }));

    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    await act(async () => {
      await Promise.resolve();
    });
    expect(await screen.findByRole('status', { name: 'Empty model' })).toBeInTheDocument();
    expect(screen.getByTestId('cad-viewer-canvas')).toBeInTheDocument();
    expect(mockGraphicsSend).toHaveBeenCalledWith({ type: 'clearArtifact' });
    expect(mockGraphicsSend).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'updateArtifact', hash: 'empty-model' }),
    );
  });

  it('should retain the viewport while an empty model gains and loses geometry', async () => {
    const runtime = createMockRuntimeDocument();
    const emptyRendering: Rendering = {
      ...mockRendering,
      artifact: { mimeType: 'model/gltf-binary', content: createEmptyGlb() },
      hash: 'empty-model',
    };
    vi.mocked(runtime.view.rendering).mockResolvedValue({ superseded: false, rendering: emptyRendering });
    mockGeometryUnits.set(helperEntryPath, createMockCadActor({ runtime, rendering: emptyRendering }));
    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);
    const canvas = screen.getByTestId('cad-viewer-canvas');
    await screen.findByRole('status', { name: 'Empty model' });
    expect(canvas).not.toHaveAttribute('data-artifact');

    act(() => {
      runtime.emitRendered(mockRendering);
    });
    await waitFor(() => {
      expect(canvas).toHaveAttribute('data-artifact', 'model/gltf-binary');
    });
    expect(screen.getByTestId('cad-viewer-canvas')).toBe(canvas);

    act(() => {
      runtime.emitRendered(emptyRendering);
    });
    await screen.findByRole('status', { name: 'Empty model' });
    expect(screen.getByTestId('cad-viewer-canvas')).toBe(canvas);
    expect(canvas).not.toHaveAttribute('data-artifact');
    expect(mockGraphicsSend).toHaveBeenCalledWith({ type: 'clearArtifact' });
  });

  it('renders the Reopen renderer button when the geometry unit is closed', () => {
    // `entryPath` is set, the file exists, but geometryUnits.get(entryPath) === undefined
    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    expect(screen.getByRole('button', { name: /reopen renderer/i })).toBeInTheDocument();
  });

  it('dispatches createGeometryUnit when Reopen renderer is clicked', () => {
    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    fireEvent.click(screen.getByRole('button', { name: /reopen renderer/i }));

    expect(mockProjectSend).toHaveBeenCalledTimes(1);
    expect(mockProjectSend).toHaveBeenCalledWith({
      type: 'createGeometryUnit',
      entryPath: helperEntryPath,
    });
  });

  it('does not render the overlay when a geometry unit exists for the entry path', () => {
    mockGeometryUnits.set(helperEntryPath, createMockCadActor());

    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    expect(screen.queryByRole('button', { name: /reopen renderer/i })).not.toBeInTheDocument();
  });

  it('leaves an editor failure to the existing issue panel when no geometry exists', () => {
    mockGeometryUnits.set(
      helperEntryPath,
      createMockCadActor({
        rendering: undefined,
        latestRenderingOutcome: 'failure',
        kernelIssues: new Map([
          [
            helperEntryPath,
            [{ message: 'editor failure sentinel', code: 'RUNTIME', type: 'runtime', severity: 'error' }],
          ],
        ]),
      }),
    );

    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    expect(screen.getByTestId('chat-stack-trace')).toBeInTheDocument();
    expect(screen.queryByRole('alert', { name: 'CAD runtime error' })).not.toBeInTheDocument();
    expect(screen.getByRole('status', { name: 'Waiting for geometry' })).toBeInTheDocument();
    expect(screen.getByTestId('cad-viewer-canvas')).toBeInTheDocument();
  });

  it('leaves editor connection failures to the existing issue panel', () => {
    mockGeometryUnits.set(
      helperEntryPath,
      createMockCadActor({
        rendering: undefined,
        kernelIssues: new Map([
          [
            '__connection__',
            [{ message: 'desktop runtime connection sentinel', code: 'RUNTIME', type: 'runtime', severity: 'error' }],
          ],
        ]),
        tags: ['cad-runtime-error'],
      }),
    );

    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    expect(screen.getByTestId('chat-stack-trace')).toBeInTheDocument();
    expect(screen.queryByRole('alert', { name: 'CAD runtime error' })).not.toBeInTheDocument();
  });

  it('keeps retained geometry visible without duplicating the editor issue panel', () => {
    mockGeometryUnits.set(
      helperEntryPath,
      createMockCadActor({
        latestRenderingOutcome: 'failure',
        kernelIssues: new Map([
          [
            helperEntryPath,
            [{ message: 'stale geometry sentinel', code: 'RUNTIME', type: 'runtime', severity: 'error' }],
          ],
        ]),
      }),
    );

    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    expect(screen.getByTestId('cad-viewer-canvas')).toBeInTheDocument();
    expect(screen.getByTestId('chat-stack-trace')).toBeInTheDocument();
    expect(screen.queryByRole('alert', { name: 'CAD runtime error' })).not.toBeInTheDocument();
  });

  it('keeps the runtime overlay for shared viewers that have no issue panel', () => {
    const message = 'shared failure sentinel';
    mockGeometryUnits.set(
      helperEntryPath,
      createMockCadActor({
        latestRenderingOutcome: 'failure',
        kernelIssues: new Map([[helperEntryPath, [{ message, code: 'RUNTIME', type: 'runtime', severity: 'error' }]]]),
      }),
    );

    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} profile='shared' />);

    expect(screen.getByTestId('cad-viewer-canvas')).toBeInTheDocument();
    expect(screen.getByRole('alert', { name: 'CAD runtime error' })).toHaveTextContent(message);
    expect(screen.queryByTestId('chat-stack-trace')).not.toBeInTheDocument();
  });

  it('does not present warnings from a successful render as a failure', () => {
    mockGeometryUnits.set(
      helperEntryPath,
      createMockCadActor({
        latestRenderingOutcome: 'success',
        kernelIssues: new Map([
          [helperEntryPath, [{ message: 'warning sentinel', code: 'RUNTIME', type: 'runtime', severity: 'warning' }]],
        ]),
      }),
    );

    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    expect(screen.getByTestId('cad-viewer-canvas')).toBeInTheDocument();
    expect(screen.queryByRole('alert', { name: 'CAD runtime error' })).not.toBeInTheDocument();
  });

  it('uses the semantic loading tag while geometry is pending', () => {
    mockGeometryUnits.set(helperEntryPath, createMockCadActor({ rendering: undefined, tags: ['cad-loading'] }));

    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    expect(screen.getByRole('status', { name: 'Loading geometry' })).toHaveAttribute('aria-busy', 'true');
  });

  /* Law 1: one create-only seed carries every camera-owned key. A project that is navigated away
   * from keeps its graphics actor, so the seed is what a cold load uses and revisit ignores. */
  it('passes one camera seed built from the persisted settings and the current entry', () => {
    const cameraView = {
      frameId: 'tau:root',
      target: [3, 4, 5],
      direction: [1, 0, 0],
      up: [0, 0, 1],
      verticalSpan: 12,
      perspectiveZoom: 1.25,
    } as const;
    mockViewSettings = {
      'view-1': {
        entryPath: helperEntryPath,
        graphicsSettings: { ...defaultGraphicsSettings, cameraFovAngle: 42, cameraView },
      },
    };
    mockGeometryUnits.set(helperEntryPath, createMockCadActor());

    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    expect(mockCameraSeed).toEqual({
      identity: helperEntryPath,
      camera: { cameraFovAngle: 42, cameraView: { kind: 'pose', ...cameraView } },
    });
  });

  /* R8: a branch with no canvas has nothing to drive a camera, and building one there would latch
   * the persisted pose against an entry the person never rendered. */
  it('builds no camera session on the branches that render no canvas', () => {
    mockViewSettings = {
      'view-1': { entryPath: helperEntryPath, graphicsSettings: { ...defaultGraphicsSettings } },
    };

    const noFile = renderViewer(<ChatViewer viewId={view1} entryPath={undefined} panelApi={mockPanelApi} />);
    expect(mockGraphicsProviderMounts).toBe(0);
    noFile.unmount();

    mockFileTree = new Map([['src/parts/gear.scad', { type: 'file', name: 'gear.scad' }]]);
    const directory = renderViewer(<ChatViewer viewId={view1} entryPath='src/parts' panelApi={mockPanelApi} />);
    expect(mockGraphicsProviderMounts).toBe(0);
    directory.unmount();

    mockFileTree = new Map();
    mockFileContent = { kind: 'orphaned' };
    renderViewer(<ChatViewer viewId={view1} entryPath='gone.scad' panelApi={mockPanelApi} />);
    expect(mockGraphicsProviderMounts).toBe(0);
    expect(mockCameraSeed).toBeUndefined();
  });

  it('shows the initial remote check, then follows the main file named by the synced manifest', () => {
    mockFileTree = new Map();
    mockFileContent = { kind: 'orphaned' };
    mockSyncStatus = { sync: { state: 'checking' } };
    const viewer = renderViewer(<ChatViewer viewId={view1} entryPath='main.scad' panelApi={mockPanelApi} />);

    /* Option C: the stage is mounted from the first frame and the open's wait is its pill's words. */
    expect(screen.getByTestId('chat-viewer-layout')).toHaveAttribute('data-slot', 'viewer-stage');
    expect(document.querySelector('[data-slot="wait-indicator-body"]')).toHaveTextContent('Opening project…');
    expect(screen.queryByRole('region', { name: 'Opening project…' })).not.toBeInTheDocument();
    expect(screen.queryByText('File not found')).not.toBeInTheDocument();

    act(() => {
      mockSyncStatus = { sync: { state: 'backedUp' } };
      for (const listener of mockSyncListeners) {
        listener();
      }
    });
    expect(screen.getByText('File not found')).toBeInTheDocument();

    mockMainEntryPath = 'bracket.scad';
    viewer.rerender(<ChatViewer viewId={view1} entryPath='main.scad' panelApi={mockPanelApi} profile='shared' />);

    expect(mockProjectSend).toHaveBeenCalledWith({ type: 'createGeometryUnit', entryPath: 'bracket.scad' });
    expect(mockPanelApi.updateParameters).toHaveBeenCalledWith({ entryPath: 'bracket.scad' });
    expect(mockPanelApi.setTitle).toHaveBeenCalledWith('bracket.scad');
  });

  it('keeps a viewer on a user-selected file when the synced main file changes', () => {
    const viewer = renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    mockMainEntryPath = 'bracket.scad';
    viewer.rerender(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} profile='shared' />);

    expect(mockPanelApi.updateParameters).not.toHaveBeenCalled();
  });

  it('recovers a missing file when its content arrives at the same path', () => {
    mockFileTree = new Map();
    mockFileContent = { kind: 'orphaned' };
    const viewer = renderViewer(<ChatViewer viewId={view1} entryPath='main.scad' panelApi={mockPanelApi} />);
    expect(screen.getByText('File not found')).toBeInTheDocument();

    mockFileTree = new Map([['main.scad', { type: 'file', name: 'main.scad' }]]);
    mockFileContent = { kind: 'text', text: 'cube();' };
    viewer.rerender(<ChatViewer viewId={view1} entryPath='main.scad' panelApi={mockPanelApi} profile='shared' />);

    expect(screen.queryByText('File not found')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /reopen renderer/i })).toBeInTheDocument();
  });

  /* Finding 4 / E1: the render timeout is owned per file by the entry's CAD actor and seeded at
   * spawn. A mount-scoped push would rewrite a live owner from a stale record on every revisit. */
  it('sends no render timeout from a mount effect and seeds a reopened unit instead', () => {
    mockViewSettings = {
      'view-1': {
        entryPath: helperEntryPath,
        graphicsSettings: { ...defaultGraphicsSettings },
      },
    };
    mockUnitSettings = { [helperEntryPath]: { renderTimeout: 30_000 } };
    const cadActor = createMockCadActor();
    mockGeometryUnits.set(helperEntryPath, cadActor);

    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    expect(cadActor.send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'setOperationTimeout' }));

    mockGeometryUnits.delete(helperEntryPath);
    mockProjectSend.mockClear();
    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);
    fireEvent.click(screen.getAllByRole('button', { name: /reopen renderer/i })[0]!);

    expect(mockProjectSend).toHaveBeenCalledWith({
      type: 'createGeometryUnit',
      entryPath: helperEntryPath,
      operationTimeout: 30_000,
    });
  });

  it('should switch a shared preview file without writing an editor view record', () => {
    renderViewer(<ChatViewer viewId={view1} entryPath={undefined} panelApi={mockPanelApi} profile='shared' />);
    fireEvent.click(screen.getByTestId('file-selector'));
    expect(mockPanelApi.updateParameters).toHaveBeenCalledWith({ entryPath: 'other.scad' });
    expect(mockViewActions.edit).not.toHaveBeenCalled();
  });

  it('should clear the camera pose, every cut and every measurement when the pane switches files', () => {
    const pinned = {
      id: measurementIdSchema.parse('measurement-pinned'),
      frameId: 'tau:root',
      startPoint: [0, 0, 0],
      endPoint: [0.02, 0, 0],
      distance: 0.02,
    } satisfies PinnedMeasurement;
    const graphics = createActor(
      graphicsMachine.provide({ actors: { probeWebGpu: createAsyncLogic({ run: async () => false }) } }),
      { input: { pinnedMeasurements: [pinned] } },
    ).start();
    onTestFinished(() => {
      graphics.stop();
    });
    graphics.send({ type: 'setSectionViewActive', payload: true });
    graphics.send({ type: 'addSectionCut', payload: { kind: 'plane', plane: 'xy' } });
    expect(graphics.getSnapshot().context.sectionCuts).toHaveLength(2);
    // Measuring, with one unpinned measurement and a point placed toward the next.
    graphics.send({ type: 'setMeasureActive', payload: true });
    graphics.send({ type: 'startMeasurement', payload: [0, 0, 0] });
    graphics.send({ type: 'completeMeasurement', payload: [0, 0.01, 0] });
    graphics.send({ type: 'startMeasurement', payload: [0, 0, 0.01] });
    expect(graphics.getSnapshot().context.measurements).toHaveLength(2);
    mockViewGraphics.set('view-1', graphics);
    const cameraView = {
      frameId: 'tau:root',
      target: [3, 4, 5],
      direction: [1, 0, 0],
      up: [0, 0, 1],
      verticalSpan: 12,
      perspectiveZoom: 1.25,
    } as const;
    mockViewSettings = {
      'view-1': {
        entryPath: helperEntryPath,
        graphicsSettings: {
          ...defaultGraphicsSettings,
          cameraFovAngle: 42,
          cameraView,
          sectionView: { active: true, cuts: [{ kind: 'plane', plane: 'xz', offset: 2, isFlipped: true }] },
        },
      },
    };
    renderViewer(<ChatViewer viewId={view1} entryPath={undefined} panelApi={mockPanelApi} />);

    fireEvent.click(screen.getByRole('button', { name: 'Select another file' }));

    expect(mockViewActions.edit).toHaveBeenCalledWith('view-1', expect.any(Function));
    const change = mockViewActions.edit.mock.lastCall?.[1] as (
      current: ReturnType<typeof workbenchRecords.view.schema.parse>,
    ) => unknown;
    expect(change(workbenchRecords.view.schema.parse({ version: 1, entryPath: helperEntryPath }))).toMatchObject({
      entryPath: 'other.scad',
      camera: { kind: 'preset', preset: 'isometric' },
      section: { active: false, cuts: [] },
      measurements: [],
    });
    /* The retained actor must drop the cuts and measurements too: Section off alone keeps the cuts, the
     * pinned measurement still draws, and the next persist writes both -- placed on geometry that is no
     * longer open -- into the record the clear just emptied. */
    expect(graphics.getSnapshot().context).toMatchObject({
      sectionCuts: [],
      isSectionViewActive: false,
      measurements: [],
      currentMeasurementStart: undefined,
    });
  });

  it('should centre the bar on the last line of a strip that passes pointer events to the canvas, never past its left edge', () => {
    mockGeometryUnits.set(helperEntryPath, createMockCadActor());

    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    const bar = screen.getByRole('group', { name: 'Viewer controls' });
    const strip = bar.parentElement!;
    expect(strip).toHaveClass(
      'pointer-events-none',
      'absolute',
      'inset-x-2',
      'bottom-2',
      'flex-col',
      'items-center-safe',
    );
    expect(strip).not.toHaveClass('items-center');
    expect(strip.lastElementChild).toBe(bar);
  });

  it('should hand AR to the bar as its mobile action, with no line above it, and keep the issues inside the bar', () => {
    mockGeometryUnits.set(helperEntryPath, createMockCadActor());

    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    const bar = screen.getByRole('group', { name: 'Viewer controls' });
    expect(screen.getAllByRole('button', { name: 'View in your space' })).toHaveLength(1);
    expect(bar).toContainElement(screen.getByRole('button', { name: 'View in your space' }));
    expect(bar).toContainElement(screen.getByTestId('chat-stack-trace'));
  });

  it('should make the viewer root the frame the shortcuts target, with no query container (R2)', () => {
    mockGeometryUnits.set(helperEntryPath, createMockCadActor());

    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    const root = screen.getByTestId('chat-viewer-layout');
    expect(root).toHaveAttribute('data-viewer-frame');
    expect(root).not.toHaveClass('@container/viewer');
    expect(root).toContainElement(screen.getByRole('group', { name: 'Viewer controls' }));
  });

  it('should leave running tools to the bar, with no status chip or tool panel', () => {
    mockAreToolsRunning = true;
    mockGeometryUnits.set(helperEntryPath, createMockCadActor());

    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    expect(screen.getByRole('group', { name: 'Viewer controls' })).toBeInTheDocument();
    expect(screen.queryByText(/section view|measur/i)).not.toBeInTheDocument();
  });

  it('should centre the build status in an empty viewer, where the model will appear', () => {
    mockGeometryUnits.set(helperEntryPath, createMockCadActor({ rendering: undefined, tags: ['cad-loading'] }));

    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    expect(screen.getByTestId('cad-viewer-canvas')).toBeInTheDocument();
    const overlay = screen.getByTestId('chat-viewer-status').closest('[data-slot="viewer-status"]')!;
    expect(overlay).toHaveClass('absolute', 'top-1/2', '-translate-y-1/2');
  });

  it('should keep the build status in the upper band over a model, below the gizmo and above its middle', () => {
    mockGeometryUnits.set(helperEntryPath, createMockCadActor());

    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    expect(screen.getByTestId('cad-viewer-canvas')).toBeInTheDocument();
    const overlay = screen.getByTestId('chat-viewer-status').closest('[data-slot="viewer-status"]')!;
    expect(overlay).toHaveClass('absolute', 'top-[clamp(5rem,16%,8rem)]');
    expect(overlay).not.toHaveClass('top-1/2');
  });

  it('anchors the gizmo to the clipped canvas region', () => {
    mockGeometryUnits.set(helperEntryPath, createMockCadActor());

    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    const canvasRegion = screen.getByTestId('cad-viewer-canvas-region');
    expect(document.querySelector(mockCadViewerProps?.gizmoContainer as string)).toBe(canvasRegion);
    expect(canvasRegion).toHaveClass('relative', 'overflow-hidden');
  });

  it('should show the hovered component name under the pointer when the canvas has a hovered component', () => {
    mockHoveredComponentId = rightRimComponentId;
    mockGeometryUnits.set(helperEntryPath, createMockCadActor());

    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    fireCanvasPointerMove(screen.getByTestId('cad-viewer-canvas-region'), { clientX: 74, clientY: 92 });

    const label = screen.getByTestId('model-component-name-badge');
    expect(label).toHaveTextContent('Right Rim');
    expect(label).toHaveAttribute('aria-hidden', 'true');
    expect(label.className).toContain('pointer-events-none');
    // The badge is placed by its own translate, outside React: a pointer move
    // restyles the label alone, never the viewer subtree.
    expect(label.style.translate).toBe('72px calc(72px - 100% - 10px)');
    expect(screen.getByTestId('chat-viewer-layout')).not.toHaveAttribute('style');
  });

  it('should place the hover badge on later pointer moves without re-rendering the viewer', () => {
    mockHoveredComponentId = rightRimComponentId;
    const cadActor = createMockCadActor();
    const onRender = vi.fn();
    mockGeometryUnits.set(helperEntryPath, cadActor);

    render(
      <KeyboardProvider>
        <Profiler id='viewer' onRender={onRender}>
          <ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />
        </Profiler>
      </KeyboardProvider>,
    );

    const canvasRegion = screen.getByTestId('cad-viewer-canvas-region');
    fireCanvasPointerMove(canvasRegion, { clientX: 74, clientY: 92 });

    // React can retry a render while bailing out a repeated state update.
    // The profiler counts committed renders, which pointer movement must avoid.
    const commitsAfterFirstMove = onRender.mock.calls.length;
    fireCanvasPointerMove(canvasRegion, { clientX: 120, clientY: 140 });
    fireCanvasPointerMove(canvasRegion, { clientX: 160, clientY: 180 });

    expect(onRender.mock.calls.length).toBe(commitsAfterFirstMove);
    expect(screen.getByTestId('model-component-name-badge').style.translate).toBe('158px calc(160px - 100% - 10px)');
  });

  it('should flip the hover badge above the pointer as the pointer nears the top of a grown bar', () => {
    mockHoveredComponentId = rightRimComponentId;
    mockGeometryUnits.set(helperEntryPath, createMockCadActor());

    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    // The viewer spans y 20–320; with three rows open the bottom controls start 150 px above its bottom edge.
    const bottomControls = screen.getByRole('group', { name: 'Viewer controls' }).parentElement!;
    // An own method: the prototype is already spied for every element.
    bottomControls.getBoundingClientRect = () => new DOMRect(18, 170, 484, 142);
    const canvasRegion = screen.getByTestId('cad-viewer-canvas-region');

    fireCanvasPointerMove(canvasRegion, { clientX: 74, clientY: 150 });
    const label = screen.getByTestId('model-component-name-badge');
    expect(label.style.translate).toBe('72px calc(130px - 100% - 10px)');

    fireCanvasPointerMove(canvasRegion, { clientX: 74, clientY: 100 });
    expect(label.style.translate).toBe('72px 90px');
  });

  it('should hide the hovered component label when the pointer leaves the canvas region', () => {
    mockHoveredComponentId = rightRimComponentId;
    mockGeometryUnits.set(helperEntryPath, createMockCadActor());

    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    const canvasRegion = screen.getByTestId('cad-viewer-canvas-region');
    fireCanvasPointerMove(canvasRegion, { clientX: 74, clientY: 92 });
    expect(screen.getByText('Right Rim')).toBeInTheDocument();

    fireEvent.pointerLeave(canvasRegion);

    expect(screen.queryByText('Right Rim')).not.toBeInTheDocument();
  });

  it('should not render the hovered component label when no component is hovered', () => {
    mockGeometryUnits.set(helperEntryPath, createMockCadActor());

    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    fireCanvasPointerMove(screen.getByTestId('cad-viewer-canvas-region'), { clientX: 74, clientY: 92 });

    expect(screen.queryByTestId('model-component-name-badge')).not.toBeInTheDocument();
  });

  it('should not render the hovered component label when the hovered id is absent from the manifest', () => {
    mockHoveredComponentId = 'component:missing';
    mockGeometryUnits.set(helperEntryPath, createMockCadActor());

    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    fireCanvasPointerMove(screen.getByTestId('cad-viewer-canvas-region'), { clientX: 74, clientY: 92 });

    expect(screen.queryByTestId('model-component-name-badge')).not.toBeInTheDocument();
  });

  it('should not render the hovered component label when the geometry unit is closed', () => {
    mockHoveredComponentId = rightRimComponentId;

    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    fireCanvasPointerMove(screen.getByTestId('cad-viewer-canvas-region'), { clientX: 74, clientY: 92 });

    expect(screen.getByRole('button', { name: /reopen renderer/i })).toBeInTheDocument();
    expect(screen.queryByTestId('model-component-name-badge')).not.toBeInTheDocument();
  });

  it('should open the model component action menu from a viewer right-click', async () => {
    mockGeometryUnits.set(helperEntryPath, createMockCadActor());

    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    const canvasRegion = screen.getByTestId('cad-viewer-canvas-region');
    const canvas = screen.getByTestId('cad-viewer-canvas');
    expect(mockCadViewerProps?.secondaryMouseButtonMode).toBe('camera-pan');
    expect(mockCadViewerProps?.eventPrefix).toBeUndefined();
    expect((mockCadViewerProps?.eventSource as RefObject<HTMLElement> | undefined)?.current).toBe(canvasRegion);

    fireCanvasPointerEvent(canvas, 'pointerdown', {
      button: 2,
      pointerId: 11,
      clientX: 150,
      clientY: 180,
    });
    fireCanvasPointerEvent(canvas, 'pointerup', {
      button: 2,
      pointerId: 11,
      clientX: 151,
      clientY: 181,
    });

    expect(await screen.findByRole('menuitem', { name: 'Focus on part' })).toBeInTheDocument();
    expect(screen.getByText('Add to chat')).toBeInTheDocument();
    expect(screen.getByText('Reveal in model tree')).toBeInTheDocument();
    expect(screen.getByText('Hide')).toBeInTheDocument();
    expect(screen.getByText('Isolate')).toBeInTheDocument();
    expect(screen.getByText('Opacity')).toBeInTheDocument();
    expect(screen.getByRole('spinbutton', { name: 'Opacity' })).toHaveValue('100');

    fireEvent.click(screen.getByText('Reveal in model tree'));

    expect(mockGraphicsSend).toHaveBeenCalledWith({
      type: 'selectModelComponent',
      unitId: helperUnitId,
      componentId: rightRimComponentId,
      source: 'viewer',
    });
    expect(mockEditorSend).toHaveBeenCalledWith({
      type: 'revealModelComponentInExplorer',
      entryPath: helperEntryPath,
      unitId: helperUnitId,
      componentId: rightRimComponentId,
    });
  });

  it('submits one manual preview request for each completed retry in the viewer menu', async () => {
    mockPreviewEnabled = true;
    presentPreviewSource(mockRendering.artifact, mockRendering.hash);
    const requestForOwner = vi.fn();
    const failedSnapshot: ReadonlyMap<string, PartThumbnailState> = new Map([
      [rightRimComponentId, { status: 'failed' }],
    ]);
    mockPreviewService = {
      subscribe: () => () => undefined,
      snapshot: () => failedSnapshot,
      announcePresentedSource: vi.fn(),
      releaseOwner: vi.fn(),
      requestForOwner,
      dispose: vi.fn(),
    } as unknown as PartThumbnailService;
    mockGeometryUnits.set(helperEntryPath, createMockCadActor());
    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    const openMenu = (): void => {
      const canvas = screen.getByTestId('cad-viewer-canvas');
      fireCanvasPointerEvent(canvas, 'pointerdown', { button: 2, pointerId: 31, clientX: 150, clientY: 180 });
      fireCanvasPointerEvent(canvas, 'pointerup', { button: 2, pointerId: 31, clientX: 151, clientY: 181 });
    };
    openMenu();
    await waitFor(() => {
      expect(requestForOwner).toHaveBeenCalled();
    });
    for (const count of [1, 2]) {
      // oxlint-disable-next-line no-await-in-loop -- The previous failed manual preview must settle before retrying again.
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Retry preview' }));
      // oxlint-disable-next-line no-await-in-loop -- Count completed manual admissions in order.
      await waitFor(() => {
        expect(requestForOwner.mock.calls.filter((call) => call[3]?.manualPartId === rightRimComponentId)).toHaveLength(
          count,
        );
      });
      if (count === 1) {
        openMenu();
      }
    }
  });

  it('resumes an unsubmitted retry for the same source and drops it after a source change', async () => {
    mockPreviewEnabled = true;
    presentPreviewSource(mockRendering.artifact, mockRendering.hash);
    const requestForOwner = vi.fn();
    const announcePresentedSource = vi.fn();
    const failedSnapshot: ReadonlyMap<string, PartThumbnailState> = new Map([
      [rightRimComponentId, { status: 'failed' }],
    ]);
    mockPreviewService = {
      subscribe: () => () => undefined,
      snapshot: () => failedSnapshot,
      announcePresentedSource,
      releaseOwner: vi.fn(),
      requestForOwner,
      dispose: vi.fn(),
    } as unknown as PartThumbnailService;
    mockGeometryUnits.set(helperEntryPath, createMockCadActor());
    const tree = (profile: 'editor' | 'shared' = 'editor') => (
      <KeyboardProvider>
        <ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} profile={profile} />
      </KeyboardProvider>
    );
    const view = render(tree());
    const openMenu = (): void => {
      const canvas = screen.getByTestId('cad-viewer-canvas');
      fireCanvasPointerEvent(canvas, 'pointerdown', { button: 2, pointerId: 32, clientX: 150, clientY: 180 });
      fireCanvasPointerEvent(canvas, 'pointerup', { button: 2, pointerId: 32, clientX: 151, clientY: 181 });
    };
    const manualCalls = () =>
      requestForOwner.mock.calls.filter((call) => call[3]?.manualPartId === rightRimComponentId);
    openMenu();
    await waitFor(() => {
      expect(requestForOwner).toHaveBeenCalled();
    });

    const canceled = Promise.withResolvers<{ previews: Array<{ key: string }>; visualKey: string }>();
    const beforeRetry = mockCanonicalPartPreviews.mock.calls.length;
    mockCanonicalPartPreviews.mockImplementation(async () => canceled.promise);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Retry preview' }));
    await waitFor(() => {
      expect(mockCanonicalPartPreviews.mock.calls.length).toBeGreaterThan(beforeRetry);
    });
    mockCanonicalPartPreviews.mockImplementation(async () => ({
      previews: [{ key: 'preview-key' }],
      visualKey: 'preview-key',
    }));
    act(() => {
      presentPreviewSource({ ...mockArtifact }, mockRendering.hash);
    });
    view.rerender(tree('shared'));
    await waitFor(() => {
      expect(manualCalls()).toHaveLength(1);
    });
    await act(async () => {
      canceled.resolve({ previews: [{ key: 'preview-key' }], visualKey: 'preview-key' });
      await canceled.promise;
    });
    expect(manualCalls()).toHaveLength(1);

    openMenu();
    const stale = Promise.withResolvers<{ previews: Array<{ key: string }>; visualKey: string }>();
    const beforeStaleRetry = mockCanonicalPartPreviews.mock.calls.length;
    mockCanonicalPartPreviews.mockImplementation(async () => stale.promise);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Retry preview' }));
    await waitFor(() => {
      expect(mockCanonicalPartPreviews.mock.calls.length).toBeGreaterThan(beforeStaleRetry);
    });
    mockCanonicalPartPreviews.mockImplementation(async () => ({
      previews: [{ key: 'preview-key' }],
      visualKey: 'preview-key',
    }));
    act(() => {
      presentPreviewSource({ ...mockArtifact }, 'new-source');
    });
    view.rerender(tree());
    await act(async () => {
      stale.resolve({ previews: [{ key: 'preview-key' }], visualKey: 'preview-key' });
      await stale.promise;
    });
    expect(manualCalls()).toHaveLength(1);
    view.rerender(tree());
    expect(manualCalls()).toHaveLength(1);
    const beforeReturn = announcePresentedSource.mock.calls.length;
    act(() => {
      presentPreviewSource({ ...mockArtifact }, mockRendering.hash);
    });
    view.rerender(tree('shared'));
    await waitFor(() => {
      expect(announcePresentedSource.mock.calls.length).toBeGreaterThan(beforeReturn);
    });
    expect(manualCalls()).toHaveLength(1);
    openMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Retry preview' }));
    await waitFor(() => {
      expect(manualCalls()).toHaveLength(2);
    });
  });

  it('should keep a right-button drag as camera pan instead of opening model component actions', () => {
    mockGeometryUnits.set(helperEntryPath, createMockCadActor());

    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    const canvas = screen.getByTestId('cad-viewer-canvas');
    fireCanvasPointerEvent(canvas, 'pointerdown', {
      button: 2,
      pointerId: 12,
      clientX: 150,
      clientY: 180,
    });
    fireCanvasPointerEvent(screen.getByTestId('cad-viewer-canvas-region'), 'pointermove', {
      pointerId: 12,
      clientX: 164,
      clientY: 180,
    });
    fireCanvasPointerEvent(canvas, 'pointerup', {
      button: 2,
      pointerId: 12,
      clientX: 164,
      clientY: 180,
    });

    expect(screen.queryByText('Focus on part')).not.toBeInTheDocument();
    expect(screen.queryByText('Hide')).not.toBeInTheDocument();
    expect(mockGraphicsSend).toHaveBeenCalledWith({ type: 'markModelPointerGestureMoved' });
  });

  it('should not render model component actions when CadViewer suppresses a right-click gesture', () => {
    mockCadViewerSecondaryPointerMode = 'suppressed';
    mockGeometryUnits.set(helperEntryPath, createMockCadActor());

    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    const canvas = screen.getByTestId('cad-viewer-canvas');
    fireCanvasPointerEvent(canvas, 'pointerdown', {
      button: 2,
      pointerId: 13,
      clientX: 150,
      clientY: 180,
    });
    fireCanvasPointerEvent(canvas, 'pointerup', {
      button: 2,
      pointerId: 13,
      clientX: 150,
      clientY: 180,
    });

    expect(screen.queryByText('Focus on part')).not.toBeInTheDocument();
    expect(screen.queryByText('Hide')).not.toBeInTheDocument();
  });

  it('should suppress the browser context menu on the viewer surface without opening model actions', () => {
    mockGeometryUnits.set(helperEntryPath, createMockCadActor());

    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    const contextMenuEvent = fireInspectableContextMenu(screen.getByTestId('cad-viewer-canvas-region'));

    expect(contextMenuEvent.defaultPrevented).toBe(true);
    expect(screen.queryByText('Focus on part')).not.toBeInTheDocument();
    expect(screen.queryByText('Hide')).not.toBeInTheDocument();
  });
});

/** Publish a new revision status to the viewer's subscribers. */
const publishSyncStatus = (next: typeof mockSyncStatus): void => {
  act(() => {
    mockSyncStatus = next;
    for (const listener of mockSyncListeners) {
      listener();
    }
  });
};

/** The percentage the stage's pill begins its current step at. */
const pillPercent = (): number =>
  Number(
    document
      .querySelector<HTMLElement>('[data-slot="wait-indicator-percent"] > span')
      ?.style.getPropertyValue('--wait-progress-first'),
  );

describe('ChatViewer stage through a wait for the model files (A15e; C11, U13, U20, P-j)', () => {
  const checking = {
    sync: { state: 'backedUp' },
    readiness: 'entryReady',
  } as const;
  const filled = { sync: { state: 'backedUp' }, readiness: 'filled' } as const;
  const largeObjects = (phase: 'fetching' | 'failed') =>
    ({
      sync: { state: 'backedUp' },
      readiness: 'filled',
      largeObjects: {
        phase,
        objects: 3,
        totalObjects: 12,
        bytes: 25,
        totalBytes: 100,
        paths: [helperEntryPath],
      },
    }) as const;

  beforeEach(() => {
    mockGeometryUnits = new Map();
    mockFileTree = new Map([[helperEntryPath, { type: 'file', name: helperEntryPath }]]);
    mockFileContent = { kind: 'text', text: 'cube();' };
    mockSyncStatus = { sync: { state: 'backedUp' } };
    mockSyncListeners.clear();
    mockSessionAvailability = 'settled';
    mockRevisionClientSend.mockClear();
    mockProjectSend.mockClear();
    mockViewGraphics.set('view-1', mockGraphicsActor);
    mockGraphicsSend.mockClear();
    vi.mocked(mockPanelApi.updateParameters).mockClear();
    mockMainEntryPath = 'main.scad';
    mockViewFields = undefined;
    /* The last render, presented by the graphics double, so a row can see whether a check keeps or clears it. */
    mockGraphicsProjection = { artifact: mockRendering.artifact, artifactKey: mockRendering.hash };
    mockGraphicsSend.mockImplementation((event: { type: string; artifact?: Artifact; hash?: string }) => {
      if (event.type === 'clearArtifact') {
        mockGraphicsProjection = { artifact: undefined, artifactKey: undefined };
        for (const listener of mockGraphicsListeners) {
          listener();
        }
      }
    });
  });

  it('C11 (A15e): should keep the viewer stage and its canvas in the DOM during the first file check, with no "Preparing model" block and no "Reopen renderer"', () => {
    mockSyncStatus = checking;
    mockSessionAvailability = 'pending';
    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    expect(screen.getByTestId('chat-viewer-layout')).toHaveAttribute('data-slot', 'viewer-stage');
    expect(screen.getByTestId('cad-viewer-canvas')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Preparing model' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /reopen renderer/i })).not.toBeInTheDocument();
    expect(screen.getByTestId('cad-viewer-canvas-region')).toHaveAttribute('aria-busy', 'true');
    /* The pill's words are laid out from the wait's start and revealed by CSS from 300 ms (UI Policy § 6). The open
       waits for this first check, so the pill says the open's one label (Progressive Loading Policy rule 18). */
    expect(document.querySelector('[data-slot="wait-indicator-body"]')).toHaveTextContent('Opening project…');
    /* The open waits for it, so the route's announcement speaks for it: the pill is seen, not announced. */
    expect(document.querySelector('[data-slot="wait-indicator"]')).not.toHaveAttribute('role');
    /* The geometry unit, and so the kernel, waits for the files: the stage creates none during the check. */
    expect(mockProjectSend).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'createGeometryUnit' }));
  });

  it('C11 (A15e): should keep one canvas element across filesChecking, ready and filesChecking', () => {
    mockSyncStatus = checking;
    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);
    const canvas = screen.getByTestId('cad-viewer-canvas');
    const stage = screen.getByTestId('chat-viewer-layout');

    mockGeometryUnits.set(helperEntryPath, createMockCadActor());
    publishSyncStatus(filled);
    expect(screen.getByTestId('cad-viewer-canvas')).toBe(canvas);
    expect(screen.getByTestId('chat-viewer-layout')).toBe(stage);
    expect(screen.getByTestId('cad-viewer-canvas-region')).not.toHaveAttribute('aria-busy');

    expect(screen.getByTestId('cad-viewer-canvas')).toHaveAttribute('data-artifact', 'model/gltf-binary');

    /* A later check: the last render stays under the pill and the stage is never replaced. */
    mockGraphicsSend.mockClear();
    publishSyncStatus(checking);
    expect(mockGraphicsSend).not.toHaveBeenCalledWith({ type: 'clearArtifact' });
    expect(screen.getByTestId('cad-viewer-canvas')).toBe(canvas);
    expect(screen.getByTestId('cad-viewer-canvas')).toHaveAttribute('data-artifact', 'model/gltf-binary');
    expect(screen.queryByRole('region', { name: 'Preparing model' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /reopen renderer/i })).not.toBeInTheDocument();
    expect(document.querySelector('[data-slot="wait-indicator"]')).toHaveAttribute('data-state', 'waiting');
  });

  it('should read "Still opening project" with "Try again" once the session reports the open\'s check slow', () => {
    mockSyncStatus = checking;
    mockSessionAvailability = 'slow';
    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    expect(document.querySelector('[data-slot="wait-indicator-body"]')).toHaveTextContent('Still opening project…');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(mockRevisionClientSend).toHaveBeenCalledWith({
      command: 'retryLargeObjects',
    });
    expect(screen.getByTestId('cad-viewer-canvas')).toBeInTheDocument();
  });

  it('should offer no "Try again" while the session has not reported the check slow', () => {
    mockSyncStatus = checking;
    mockSessionAvailability = 'pending';
    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('should show a download of the model files as the stage pill with its percent (K-e, component half)', () => {
    /* The view runs the entry the download fetches, so it is in the render closure (T6). */
    mockViewSettings = { 'view-1': { entryPath: helperEntryPath, graphicsSettings: defaultGraphicsSettings } };
    mockSyncStatus = largeObjects('fetching');
    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    const pill = document.querySelector('[data-slot="wait-indicator-body"]');
    expect(pill).toHaveTextContent('Downloading model files…');
    expect(pillPercent()).toBe(25);
    /* A wait after the open is its own group: the route's announcement is quiet, so the pill says it (rule 22). */
    expect(document.querySelector('[data-slot="wait-indicator"]')).toHaveAttribute('role', 'status');
    expect(screen.getByTestId('cad-viewer-canvas')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Downloading model files' })).not.toBeInTheDocument();
  });

  it('should draw a failed download as the stage failure overlay with "Try again", keeping the canvas', () => {
    mockSyncStatus = largeObjects('fetching');
    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);
    const canvas = screen.getByTestId('cad-viewer-canvas');

    publishSyncStatus(largeObjects('failed'));
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Couldn’t download model files');
    expect(alert).toHaveTextContent('Your files are open; the model needs the rest of them to render.');
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(mockRevisionClientSend).toHaveBeenCalledWith({
      command: 'retryLargeObjects',
    });
    expect(screen.getByTestId('cad-viewer-canvas')).toBe(canvas);
    expect(screen.queryByRole('button', { name: /reopen renderer/i })).not.toBeInTheDocument();
  });

  it('should still offer "Reopen renderer" once the files are here and the geometry unit is closed', () => {
    mockSyncStatus = checking;
    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);
    publishSyncStatus(filled);

    expect(screen.getByRole('button', { name: /reopen renderer/i })).toBeInTheDocument();
  });

  /* D21 round 1, D1: an entry other than main gets its unit only after the files settle, so the commit at ready has
     neither a wait nor a unit; the canvas stays through that gap. */
  it('C11 (A15e): should keep one canvas element from the check until the geometry unit for a non-main entry arrives', () => {
    mockSyncStatus = checking;
    const viewer = renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);
    const canvas = screen.getByTestId('cad-viewer-canvas');

    publishSyncStatus(filled);
    expect(screen.getByTestId('cad-viewer-canvas')).toBe(canvas);

    mockGeometryUnits.set(helperEntryPath, createMockCadActor());
    viewer.rerender(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);
    expect(screen.getByTestId('cad-viewer-canvas')).toBe(canvas);
  });

  /* D21 round 1, D2: a main that changes during the check is followed once the files settle, not before. */
  it('P-j (A15e): should follow a changed main only once the files settle, starting no geometry during the check', () => {
    mockFileTree = new Map([
      ['main.scad', { type: 'file', name: 'main.scad' }],
      ['bracket.scad', { type: 'file', name: 'bracket.scad' }],
    ]);
    mockSyncStatus = checking;
    const viewer = renderViewer(<ChatViewer viewId={view1} entryPath='main.scad' panelApi={mockPanelApi} />);

    mockMainEntryPath = 'bracket.scad';
    viewer.rerender(<ChatViewer viewId={view1} entryPath='main.scad' panelApi={mockPanelApi} profile='editor' />);
    expect(mockProjectSend).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'createGeometryUnit' }));
    expect(mockPanelApi.updateParameters).not.toHaveBeenCalled();

    publishSyncStatus(filled);
    expect(mockPanelApi.updateParameters).toHaveBeenCalledWith({ entryPath: 'bracket.scad' });
  });

  /* D21 round 1, D3: an entry the tree has not landed yet is not "not found" while the files are checked. */
  it('U13 (A15e): should keep the stage and the last render while the check has not landed the entry', () => {
    mockFileTree = new Map();
    mockFileContent = { kind: 'orphaned' };
    mockSyncStatus = { sync: { state: 'backedUp' }, readiness: 'treeReady' };
    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);

    expect(screen.queryByText('File not found')).not.toBeInTheDocument();
    expect(screen.getByTestId('cad-viewer-canvas')).toBeInTheDocument();
    expect(mockGraphicsSend).not.toHaveBeenCalledWith({ type: 'clearArtifact' });

    publishSyncStatus(filled);
    expect(screen.getByText('File not found')).toBeInTheDocument();
    expect(mockGraphicsSend).toHaveBeenCalledWith({ type: 'clearArtifact' });
  });

  /* D21 round 2, D1: a known absence stays through a later check, so a pull never swaps it for a stage and back. */
  it('U13 (A15e): should keep a settled "File not found" through a later check, mounting no canvas', () => {
    mockFileTree = new Map();
    mockFileContent = { kind: 'orphaned' };
    mockSyncStatus = filled;
    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);
    const notFound = screen.getByText('File not found');
    const canvases = new Set<Element>();
    const observer = new MutationObserver(() => {
      for (const canvas of document.querySelectorAll('[data-testid="cad-viewer-canvas"]')) {
        canvases.add(canvas);
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    try {
      publishSyncStatus(checking);
      expect(screen.getByText('File not found')).toBe(notFound);
      publishSyncStatus(filled);
      expect(screen.getByText('File not found')).toBe(notFound);
      expect([...canvases]).toEqual([]);
    } finally {
      observer.disconnect();
    }
  });

  /* D21 round 2, D3: a main renamed by the tree write is followed in the settle commit, before its old file reads
     missing, so the last render is not cleared and "File not found" never shows. */
  it('U13 (A15e): should follow a main renamed during a later check without flashing "File not found" or clearing the render', () => {
    mockFileTree = new Map([['bracket.scad', { type: 'file', name: 'bracket.scad' }]]);
    mockFileContent = { kind: 'orphaned' };
    mockSyncStatus = checking;
    const viewer = renderViewer(<ChatViewer viewId={view1} entryPath='main.scad' panelApi={mockPanelApi} />);
    const canvas = screen.getByTestId('cad-viewer-canvas');
    mockMainEntryPath = 'bracket.scad';
    viewer.rerender(<ChatViewer viewId={view1} entryPath='main.scad' panelApi={mockPanelApi} profile='editor' />);
    const notFound: Element[] = [];
    const observer = new MutationObserver(() => {
      notFound.push(...screen.queryAllByText('File not found'));
    });
    observer.observe(document.body, { childList: true, subtree: true });
    try {
      publishSyncStatus(filled);
    } finally {
      observer.disconnect();
    }
    expect(notFound).toEqual([]);
    expect(mockGraphicsSend).not.toHaveBeenCalledWith({ type: 'clearArtifact' });
    expect(screen.getByTestId('cad-viewer-canvas')).toBe(canvas);
    expect(mockPanelApi.updateParameters).toHaveBeenCalledWith({ entryPath: 'bracket.scad' });
  });

  /* D21 round 2, D4: an unbound view has no record to write, so its controls get no per-view commands. */
  it('should give an unbound view no per-view commands while the files are checked', () => {
    mockSyncStatus = checking;
    renderViewer(<ChatViewer viewId={view1} entryPath={undefined} panelApi={mockPanelApi} />);

    expect(screen.getByRole('group', { name: 'Viewer controls' })).toBeInTheDocument();
    expect(mockViewFields).toBeUndefined();
  });

  /* D21 round 2, D6: the build status stays mounted through a later check; it gives way only while the pill shows. */
  it('should keep the build status mounted through a later check', () => {
    mockSyncStatus = checking;
    renderViewer(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />);
    publishSyncStatus(filled);
    const status = screen.getByTestId('chat-viewer-status');

    publishSyncStatus(checking);
    expect(screen.getByTestId('chat-viewer-status')).toBe(status);
    publishSyncStatus(filled);
    expect(screen.getByTestId('chat-viewer-status')).toBe(status);
  });

  /* D21 round 3: a view with no recorded entry is bound to main by the adapter in the settle commit's layout effect, so
     the settle commit itself keeps the stage rather than drawing "No file selected" first. */
  it('U13 (A15e): should keep the stage of a view still to be bound to main as the files settle', () => {
    mockSyncStatus = checking;
    renderViewer(<ChatViewer viewId={view1} entryPath={undefined} panelApi={mockPanelApi} />);
    const stage = screen.getByTestId('chat-viewer-layout');

    publishSyncStatus(filled);
    expect(screen.queryByText('No file selected')).not.toBeInTheDocument();
    expect(screen.queryByText('No model yet')).not.toBeInTheDocument();
    expect(screen.getByTestId('chat-viewer-layout')).toBe(stage);
    /* A view still to be bound has no unit to reopen. */
    expect(screen.queryByRole('button', { name: /reopen renderer/i })).not.toBeInTheDocument();
  });

  it('U13 (A15e): should show no empty state for an unbound view while the files are checked', () => {
    mockSyncStatus = checking;
    renderViewer(<ChatViewer viewId={view1} entryPath={undefined} panelApi={mockPanelApi} />);

    expect(screen.queryByText('No model yet')).not.toBeInTheDocument();
    expect(screen.queryByText('No file selected')).not.toBeInTheDocument();
    expect(screen.getByTestId('chat-viewer-layout')).toHaveAttribute('data-slot', 'viewer-stage');
  });
});

describe('ChatViewer stage through a cloud open (cloud open loading states, option C)', () => {
  const opening = { sync: { state: 'checking' } } as const;
  const downloading = { sync: { state: 'checking', pullPhase: 'fetching' } } as const;
  const preparing = { sync: { state: 'checking', pullPhase: 'applying' } } as const;
  const downloadingWithNumbers = {
    sync: { state: 'checking', pullPhase: 'fetching' },
    largeObjects: {
      phase: 'fetching',
      objects: 189,
      totalObjects: 295,
      bytes: 44.8 * 1024 * 1024,
      totalBytes: 70 * 1024 * 1024,
      paths: [helperEntryPath],
    },
  } as const;
  const landed = { sync: { state: 'backedUp' } } as const;
  /* The wait clock reads the faked `Date`, so the pill's start and the caption's and slow marks share one timeline. */
  const fakeClock = { now: (): number => Date.now() };

  const renderOpen = (open?: OpenWait): ReturnType<typeof render> =>
    render(<ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={mockPanelApi} />, {
      wrapper: ({ children }) => (
        <WaitClockProvider clock={fakeClock}>
          <MemoryRouter>
            <KeyboardProvider>
              <TooltipProvider>
                <openWaitContext.Provider value={open}>{children}</openWaitContext.Provider>
              </TooltipProvider>
            </KeyboardProvider>
          </MemoryRouter>
        </WaitClockProvider>
      ),
    });
  const pill = (): Element | undefined => document.querySelector('[data-slot="wait-indicator-body"]') ?? undefined;
  const caption = (): Element | undefined => document.querySelector('[data-slot="viewer-wait-caption"]') ?? undefined;
  const captionText = (): HTMLElement | undefined =>
    document.querySelector<HTMLElement>('[data-slot="viewer-wait-caption-text"]') ?? undefined;
  const slowCaption = (): HTMLElement | undefined =>
    document.querySelector<HTMLElement>('[data-slot="viewer-wait-caption-slow"]') ?? undefined;
  const slowDelay = (element: Element | undefined): string | undefined =>
    element instanceof HTMLElement ? element.style.getPropertyValue('--wait-slow-delay') : undefined;
  const detailDelay = (element: Element | undefined): string | undefined =>
    element instanceof HTMLElement ? element.style.getPropertyValue('--wait-detail-delay') : undefined;
  const advance = (milliseconds: number): void => {
    act(() => {
      vi.advanceTimersByTime(milliseconds);
    });
  };

  beforeEach(() => {
    /* The page's one WebGPU probe holds a timeout. Started here, on the real clock, it is never among the fake timers
       these tests count, whichever of them mounts the first viewer. */
    canDrawFieldView();
    vi.useFakeTimers({ now: 1_000_000 });
    mockGeometryUnits = new Map();
    mockFileTree = new Map();
    mockFileContent = { kind: 'orphaned' };
    mockSyncListeners.clear();
    mockSessionAvailability = 'settled';
    mockCanOpenCloudProject = true;
    mockSyncNow.mockClear();
    mockConnectRemote.mockClear();
    mockRevisionClientSend.mockClear();
    mockProjectSend.mockClear();
    mockViewGraphics.set('view-1', mockGraphicsActor);
    mockMainEntryPath = 'main.scad';
    mockGraphicsProjection = { artifact: undefined, artifactKey: undefined };
  });

  afterEach(() => {
    vi.useRealTimers();
    mockSyncStatus = { sync: { state: 'backedUp' } };
    mockViewSettings = {};
  });

  it('should keep one stage from the first frame through opening, downloading and preparing, the pill saying one label', () => {
    mockSyncStatus = opening;
    renderOpen();
    const stage = screen.getByTestId('chat-viewer-layout');
    expect(stage).toHaveAttribute('data-slot', 'viewer-stage');
    expect(pill()).toHaveTextContent('Opening project…');
    /* The pill is timed by the ladder: a fresh open reveals it 300 ms in (UI Policy § 6). */
    expect(pill()).toHaveStyle('--wait-reveal-delay: 300ms');
    expect(screen.getByTestId('cad-viewer-canvas-region')).toHaveAttribute('aria-busy', 'true');

    /* One label for the whole open (Progressive Loading Policy rules 18 and 19): no step, device or transport words. */
    const body = pill();
    publishSyncStatus(downloading);
    expect(screen.getByTestId('chat-viewer-layout')).toBe(stage);
    expect(pill()).toBe(body);
    expect(document.querySelector('[data-slot="wait-indicator-label"]')).toMatchTextContent(/^Opening project…$/u);

    publishSyncStatus(preparing);
    expect(screen.getByTestId('chat-viewer-layout')).toBe(stage);
    expect(document.querySelector('[data-slot="wait-indicator-label"]')).toMatchTextContent(/^Opening project…$/u);
    expect(stage).not.toMatchTextContent(/Downloading|Preparing|device/u);

    /* No full-pane placeholder at any step, and no empty state before the files are known. */
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
    expect(screen.queryByText('File not found')).not.toBeInTheDocument();
  });

  it('should keep the same stage when the open lands and draw the canvas only then', () => {
    mockSyncStatus = downloading;
    renderOpen();
    const stage = screen.getByTestId('chat-viewer-layout');
    /* Nothing takes a camera move into a checkout the open has yet to land. */
    expect(screen.queryByTestId('cad-viewer-canvas')).not.toBeInTheDocument();

    mockFileTree = new Map([[helperEntryPath, { type: 'file', name: helperEntryPath }]]);
    mockFileContent = { kind: 'text', text: 'cube();' };
    publishSyncStatus(landed);
    expect(screen.getByTestId('chat-viewer-layout')).toBe(stage);
    expect(screen.getByTestId('cad-viewer-canvas')).toBeInTheDocument();
  });

  it('should write no view record from the controls while the project is still opening', () => {
    mockSyncStatus = downloading;
    renderOpen();
    expect(mockViewFields).toBeUndefined();
  });

  it('should lay out one caption row of one height in every step, with words only for a download’s numbers', () => {
    mockSyncStatus = opening;
    renderOpen();
    expect(caption()).toHaveClass('absolute', 'top-full', 'h-4', 'text-xs', 'text-muted-foreground');
    /* A step with no numbers has no detail line: no sentence fills it. */
    expect(caption()?.textContent).toBe('');

    advance(3000);
    expect(caption()?.textContent).toBe('');

    /* A download with no known size has no numbers either; only what to do is laid out, hidden until a stall. */
    publishSyncStatus(downloading);
    expect(captionText()?.textContent).toBe('');

    publishSyncStatus(downloadingWithNumbers);
    expect(caption()).toHaveClass('h-4');
    expect(captionText()).toMatchTextContent(/^189 of 295 files, 44\.8 MB of 70\.0 MB$/u);

    publishSyncStatus(preparing);
    expect(caption()).toHaveClass('h-4');
    expect(caption()?.textContent).toBe('');
  });

  it('should show the download numbers by CSS once the open passes 1 s, with no timer', () => {
    mockSyncStatus = downloadingWithNumbers;
    renderOpen();
    expect(pill()).toHaveTextContent('Opening project…');
    expect(pillPercent()).toBe(29);
    /* The words are laid out from the start and revealed by `wait-detail` at the ladder's detail mark. */
    expect(captionText()).toHaveTextContent('189 of 295 files, 44.8 MB of 70.0 MB');
    expect(captionText()).toHaveClass('wait-detail');
    expect(detailDelay(captionText())).toBe('1000ms');
    expect(vi.getTimerCount()).toBe(0);

    /* Time passing re-renders nothing: the same element keeps its delay, which CSS counts down. */
    const text = captionText();
    advance(5000);
    expect(captionText()).toBe(text);
    expect(detailDelay(captionText())).toBe('1000ms');
  });

  it('should start the stage’s own clock when it mounts part way through the open', () => {
    /* T9: the open no longer waits for the model's files, so a download the stage finds as it mounts starts its clock
       there, with the full indicator delay: a download that ends within it shows nothing. */
    mockSessionAvailability = 'pending';
    mockViewSettings = { 'view-1': { entryPath: helperEntryPath, graphicsSettings: defaultGraphicsSettings } };
    mockFileTree = new Map([[helperEntryPath, { type: 'file', name: helperEntryPath }]]);
    mockFileContent = { kind: 'text', text: 'cube();' };
    mockSyncStatus = {
      sync: { state: 'backedUp' },
      readiness: 'filled',
      largeObjects: downloadingWithNumbers.largeObjects,
    };
    renderOpen();
    /* A wait the open bore is the open's: it says the open's one label. */
    expect(pill()).toHaveTextContent('Opening project…');
    expect(captionText()).toHaveTextContent('189 of 295 files, 44.8 MB of 70.0 MB');
    expect(pill()).toHaveStyle('--wait-reveal-delay: 300ms');
    expect(detailDelay(captionText())).toBe('1000ms');
  });

  it('should offer the slow words and "Try again" only after 10 s in which the download made no progress', () => {
    mockSyncStatus = opening;
    renderOpen();
    const body = pill();
    advance(2000);
    publishSyncStatus(downloadingWithNumbers);
    /* The pill keeps its element and its own clock through the step: it does not restart. */
    expect(pill()).toBe(body);
    expect(pill()).toHaveStyle('--wait-reveal-delay: 300ms');
    /* The download's start is progress: the slow mark is 10 s from it, not from the open's start. */
    expect(slowDelay(pill())).toBe('10000ms');
    const label = document.querySelector('[data-slot="wait-indicator-label"]');
    const slowWords = document.querySelector('[data-slot="wait-indicator-slow"]');
    expect(label).toMatchTextContent(/^Opening project…$/u);
    expect(label).toHaveClass('wait-until-slow');
    expect(slowWords).toHaveTextContent('Still opening project…');
    expect(slowWords).toHaveClass('wait-widen-slow');

    /* The caption's numbers give way, and what to do appears, at the same mark. */
    expect(captionText()?.firstElementChild).toHaveClass('wait-until-slow');
    expect(slowDelay(captionText()?.firstElementChild ?? undefined)).toBe('10000ms');
    expect(slowCaption()).toHaveTextContent('Check your connection, then try again.');
    expect(slowCaption()).toHaveClass('wait-after-slow');
    expect(slowDelay(slowCaption())).toBe('10000ms');

    /* One "Try again", hidden (so neither focusable nor in the accessibility tree) until the mark. */
    const retries = within(document.body).getAllByRole('button', { name: 'Try again', hidden: true });
    expect(retries).toHaveLength(1);
    expect(slowWords).toContainElement(retries[0]!);
    expect(vi.getTimerCount()).toBe(0);

    /* Bytes arrive 8 s later: the slow mark moves to 10 s after them, on new elements, so a moving download never
       reads as slow. */
    advance(8000);
    publishSyncStatus({
      ...downloadingWithNumbers,
      largeObjects: { ...downloadingWithNumbers.largeObjects, objects: 190, bytes: 45 * 1024 * 1024 },
    });
    expect(pill()).toBe(body);
    expect(document.querySelector('[data-slot="wait-indicator-label"]')).not.toBe(label);
    expect(slowDelay(pill())).toBe('10000ms');
    expect(slowDelay(slowCaption())).toBe('10000ms');
    expect(captionText()).toHaveTextContent('190 of 295 files, 45.0 MB of 70.0 MB');

    fireEvent.click(within(document.body).getByRole('button', { name: 'Try again', hidden: true }));
    expect(mockSyncNow).toHaveBeenCalledOnce();

    /* The download is done: the slow words and Try again go with it. */
    publishSyncStatus(preparing);
    expect(pill()).toBe(body);
    expect(pill()).toHaveTextContent('Opening project…');
    expect(document.querySelector('[data-slot="wait-indicator-slow"]')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again', hidden: true })).not.toBeInTheDocument();
    expect(slowCaption()).toBeUndefined();
  });

  it('should never show a percentage lower than one it showed under the same label', () => {
    mockSyncStatus = downloadingWithNumbers;
    renderOpen();
    /* 64% of the bytes, inside the 10 to 40 the download has of the whole open. */
    expect(pillPercent()).toBe(29);

    /* Bytes arrive for the same transfer: the percentage moves on. */
    publishSyncStatus({
      ...downloadingWithNumbers,
      largeObjects: { ...downloadingWithNumbers.largeObjects, bytes: 52.5 * 1024 * 1024 },
    });
    expect(pillPercent()).toBe(32);

    /* A new transfer starts its own count (a fill begun again over the remaining files): the percentage would go back, so
       it stands until the new count passes it. The numbers stay true to the transfer. */
    publishSyncStatus({
      ...downloadingWithNumbers,
      largeObjects: {
        ...downloadingWithNumbers.largeObjects,
        objects: 2,
        totalObjects: 106,
        bytes: 1024 * 1024,
        totalBytes: 17.5 * 1024 * 1024,
      },
    });
    expect(document.querySelector('[data-slot="wait-indicator-label"]')).toMatchTextContent(/^Opening project…$/u);
    expect(pillPercent()).toBe(32);
    expect(captionText()).toHaveTextContent('2 of 106 files, 1.0 MB of 17.5 MB');
  });

  it('should not announce the pill or the caption itself: the open has one route announcement', () => {
    mockSyncStatus = downloadingWithNumbers;
    renderOpen();
    advance(3000);
    expect(document.querySelector('[data-slot="wait-indicator"]')).not.toHaveAttribute('role');
    expect(caption()).not.toHaveAttribute('role');
    expect(caption()).not.toHaveAttribute('aria-live');
  });

  it('should show no pill for a cached open that never waits', () => {
    mockSyncStatus = landed;
    mockFileTree = new Map([[helperEntryPath, { type: 'file', name: helperEntryPath }]]);
    mockFileContent = { kind: 'text', text: 'cube();' };
    renderOpen();
    expect(document.querySelector('[data-slot="wait-indicator"]')).not.toBeInTheDocument();
    expect(caption()).toBeEmptyDOMElement();
  });

  it('should show no pill for an open that lands before 300 ms', () => {
    mockSyncStatus = opening;
    renderOpen();
    advance(200);
    mockFileTree = new Map([[helperEntryPath, { type: 'file', name: helperEntryPath }]]);
    mockFileContent = { kind: 'text', text: 'cube();' };
    publishSyncStatus(landed);
    expect(document.querySelector('[data-slot="wait-indicator"]')).toHaveAttribute('data-state', 'idle');
    expect(pill()).toBeUndefined();
    expect(caption()).toBeEmptyDOMElement();
  });

  it.each([
    {
      name: 'offline',
      status: { sync: { state: 'checking', online: false } },
      summary: 'You’re offline',
      message: 'This project isn’t on this device yet. Go online, then try again.',
      retried: mockSyncNow,
    },
    {
      name: 'failed',
      status: { sync: { state: 'checking' }, remote: { phase: 'failed' } },
      summary: 'Couldn’t open this project',
      message: 'The download didn’t finish. Try again.',
      retried: mockConnectRemote,
    },
  ] as const)(
    'should say a $name open in the stage failure card with "Try again", keeping the stage',
    ({ status, summary, message, retried }) => {
      mockSyncStatus = opening;
      renderOpen();
      const stage = screen.getByTestId('chat-viewer-layout');
      publishSyncStatus(status);

      /* The route's announcement says the failure: the card is a labelled group, not a second alert (rule 22). */
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      const notice = screen.getByRole('group', { name: summary });
      expect(notice).toHaveAttribute('data-slot', 'viewer-failure');
      expect(notice).toHaveTextContent(message);
      expect(screen.getByTestId('chat-viewer-layout')).toBe(stage);
      expect(pill()).toBeUndefined();
      expect(screen.getAllByRole('button', { name: 'Try again' })).toHaveLength(1);
      fireEvent.click(within(notice).getByRole('button', { name: 'Try again' }));
      expect(retried).toHaveBeenCalledOnce();
    },
  );

  it('should ask an account that may not open the project to sign in, with the placeholder’s "Open History"', () => {
    mockSyncStatus = opening;
    mockCanOpenCloudProject = false;
    renderOpen();

    const notice = screen.getByRole('group', { name: 'Sign in to continue' });
    expect(notice).toHaveTextContent('Sign in with the account you used to open this project.');
    expect(within(notice).getByRole('link', { name: 'Open History' })).toHaveAttribute(
      'href',
      expect.stringContaining('workbench=revisions') as string,
    );
    expect(screen.getByTestId('chat-viewer-layout')).toHaveAttribute('data-slot', 'viewer-stage');
  });

  /* The view's graphics come only once the project is loaded here, which a cold open reaches after its waits start: the
     stage says each wait without them, rather than "Initializing viewer…" (cloud open loading states, option C). */
  describe('before the project is loaded and the view has its graphics', () => {
    beforeEach(() => {
      mockViewGraphics.delete('view-1');
      mockGraphicsSend.mockClear();
      mockConnectRemote.mockClear();
    });

    it.each([
      { name: 'opening', status: opening, label: 'Opening project…' },
      { name: 'downloading', status: downloading, label: 'Opening project…' },
      { name: 'preparing', status: preparing, label: 'Opening project…' },
    ] as const)('should lay out the stage with the $name pill from the first frame', ({ status, label }) => {
      mockSyncStatus = status;
      renderOpen();
      expect(screen.queryByText('Initializing viewer…')).not.toBeInTheDocument();
      expect(screen.getByTestId('chat-viewer-layout')).toHaveAttribute('data-slot', 'viewer-stage');
      expect(pill()).toHaveTextContent(label);
      expect(caption()).toBeInTheDocument();
      expect(screen.getByTestId('cad-viewer-canvas-region')).toHaveAttribute('aria-busy', 'true');
      /* No canvas and no controls without graphics, and nothing sent to graphics that are not there. */
      expect(screen.queryByTestId('cad-viewer-canvas')).not.toBeInTheDocument();
      expect(screen.queryByRole('group', { name: 'Viewer controls' })).not.toBeInTheDocument();
      expect(mockGraphicsSend).not.toHaveBeenCalled();
    });

    it('should say a failed open in the stage failure card with "Try again"', () => {
      mockSyncStatus = { sync: { state: 'checking' }, remote: { phase: 'failed' } };
      renderOpen();
      expect(screen.queryByText('Initializing viewer…')).not.toBeInTheDocument();
      const notice = screen.getByRole('group', { name: 'Couldn’t open this project' });
      expect(notice).toHaveAttribute('data-slot', 'viewer-failure');
      fireEvent.click(within(notice).getByRole('button', { name: 'Try again' }));
      expect(mockConnectRemote).toHaveBeenCalledOnce();
    });

    it('should keep the same stage when the graphics arrive part way through the open, and draw the canvas once it lands', () => {
      mockSyncStatus = downloading;
      renderOpen();
      const stage = screen.getByTestId('chat-viewer-layout');

      mockViewGraphics.set('view-1', mockGraphicsActor);
      publishSyncStatus(preparing);
      expect(screen.getByTestId('chat-viewer-layout')).toBe(stage);
      expect(pill()).toHaveTextContent('Opening project…');
      expect(screen.queryByTestId('cad-viewer-canvas')).not.toBeInTheDocument();

      mockFileTree = new Map([[helperEntryPath, { type: 'file', name: helperEntryPath }]]);
      mockFileContent = { kind: 'text', text: 'cube();' };
      publishSyncStatus(landed);
      expect(screen.getByTestId('chat-viewer-layout')).toBe(stage);
      expect(screen.getByTestId('cad-viewer-canvas')).toBeInTheDocument();
    });

    it('should keep the same stage, with no empty state or "Reopen renderer", when the open lands before the graphics', () => {
      mockSyncStatus = downloading;
      const view = renderOpen();
      const stage = screen.getByTestId('chat-viewer-layout');

      mockFileTree = new Map([[helperEntryPath, { type: 'file', name: helperEntryPath }]]);
      mockFileContent = { kind: 'text', text: 'cube();' };
      publishSyncStatus(landed);
      expect(screen.getByTestId('chat-viewer-layout')).toBe(stage);
      expect(screen.queryByText('Initializing viewer…')).not.toBeInTheDocument();
      expect(screen.queryByText('File not found')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Reopen renderer' })).not.toBeInTheDocument();
      expect(screen.queryByTestId('cad-viewer-canvas')).not.toBeInTheDocument();

      /* The project is loaded here: its view gets its graphics, and the stage draws the canvas. */
      mockViewGraphics.set('view-1', mockGraphicsActor);
      view.rerender(
        <ChatViewer viewId={view1} entryPath={helperEntryPath} panelApi={{ ...mockPanelApi } as DockviewPanelApi} />,
      );
      expect(screen.getByTestId('chat-viewer-layout')).toBe(stage);
      expect(screen.getByTestId('cad-viewer-canvas')).toBeInTheDocument();
    });

    it('should lay out the stage for a project that never waited, with the open’s pill until its graphics start', () => {
      mockSyncStatus = landed;
      mockFileTree = new Map([[helperEntryPath, { type: 'file', name: helperEntryPath }]]);
      mockFileContent = { kind: 'text', text: 'cube();' };
      renderOpen({ startedAt: Date.now() - 100, isRevealed: true, record: createOpenWaitRecord() });
      expect(screen.getByTestId('chat-viewer-layout')).toHaveAttribute('data-slot', 'viewer-stage');
      expect(pill()).toHaveTextContent('Opening project…');
      /* On the open's clock, 100 ms in. */
      expect(pill()).toHaveStyle('--wait-reveal-delay: 200ms');
    });
  });
});
