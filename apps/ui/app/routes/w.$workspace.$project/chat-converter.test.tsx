import { compileExportConfigurationManifest } from '#components/machines/configuration-manifest.js';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { mock } from 'vitest-mock-extended';
import { ObservationService } from '@taucad/fs-client/observation-service';
import type { FileContentResult } from '@taucad/fs-client/file-content-service';
import { FileContentService } from '@taucad/fs-client/file-content-service';
import { WorkerChangeChannel } from '@taucad/fs-client/worker-change-channel';
import { WorkspacePathResolver } from '@taucad/fs-client/workspace-path-resolver';
import { RefreshGenerationGuard } from '@taucad/fs-client/refresh-generation-guard';
import type { ComposedViewClient } from '@taucad/fs-client/composed-view-client';
import { withAuthorityDigest } from '@taucad/ui-core/lib/composed-view-client.fixture';
import { MemoryProvider } from '@taucad/filesystem/backend';
import type { ActorRefFrom } from 'xstate';
import type { CapabilitiesManifest, Evaluation, ExportRoute, Rendering } from '@taucad/runtime';
import { createMockRuntimeDocument } from '@taucad/runtime-testing';
import type { FileExtension, FileParameterEntry, JSONValue } from '@taucad/types';
import type { JSONSchema7 } from '@taucad/json-schema';
import { admitParameterManifest } from '@taucad/parameters';
import { bambuA1MiniMachine, bambuMachine } from '@taucad/bambu';
import { imageEdgeSchemas } from '@taucad/image';
import { toJSONSchema, z } from 'zod';
import type * as RjsfCore from '@rjsf/core';
import type { cadMachine } from '#machines/cad.machine.js';
import type { ParameterSetService } from '@taucad/ui-core/services/parameter-set-service';
import { awaitFreshRender } from '#machines/await-fresh-render.js';
import { toast } from '@taucad/ui/components/sonner';
import { reportFirstExport } from '#telemetry/onboarding-telemetry.js';
import type * as OnboardingTelemetryModule from '#telemetry/onboarding-telemetry.js';

vi.mock('#hooks/use-project-availability.js', () => ({
  useProjectAvailability: () => 'ready',
  useModelAvailability: () => 'ready',
  useLargeObjectPending: () => false,
}));

vi.mock('#machines/await-fresh-render.js', () => ({ awaitFreshRender: vi.fn() }));
vi.mock('#telemetry/onboarding-telemetry.js', async (importOriginal) => ({
  ...(await importOriginal<typeof OnboardingTelemetryModule>()),
  reportFirstExport: vi.fn(),
}));

vi.mock('@xstate/react', () => ({
  useSelector: (actor: { getSnapshot: () => unknown } | undefined, selector: (state: unknown) => unknown) => {
    if (!actor) {
      return selector(undefined);
    }
    return selector(actor.getSnapshot());
  },
}));

let mockCapabilities: CapabilitiesManifest | undefined;
let mockRendering: Rendering | undefined;
let mockHelperRendering: Rendering | undefined;
let mockDocumentFixture = createMockRuntimeDocument();
let mockEvaluation = mockDocumentFixture.evaluation;
let mockActiveKernelId: string | undefined = 'replicad';
let mockLatestRenderingOutcome: 'success' | 'failure' | undefined = 'success';
let mockKernelIssues = new Map<string, Array<{ message: string; code: string; type: string; severity: string }>>();

function fidelityRank(fidelity: ExportRoute['fidelity']): number {
  return fidelity === 'brep' ? 0 : 1;
}

function directnessRank(route: ExportRoute): number {
  return route.transcoderId === undefined ? 0 : 1;
}

const mockKernelClient = {
  get capabilities(): CapabilitiesManifest | undefined {
    return mockCapabilities;
  },
  routesFor(format: FileExtension): readonly ExportRoute[] {
    if (!mockCapabilities) {
      return [];
    }
    return mockCapabilities.routes.filter((route) => route.targetFormat === format);
  },
  bestRouteFor(format: FileExtension, options?: { readonly kernelId?: string }): ExportRoute | undefined {
    if (!mockCapabilities) {
      return undefined;
    }
    const matches = mockCapabilities.routes.filter((route) => route.targetFormat === format);
    if (matches.length === 0) {
      return undefined;
    }
    const kernelMatches = options?.kernelId ? matches.filter((route) => route.kernelId === options.kernelId) : matches;
    const candidates = kernelMatches.length > 0 ? kernelMatches : matches;
    const indexed = candidates.map((route, index) => ({ route, index }));
    indexed.sort((a, b) => {
      const fidelityDelta = fidelityRank(a.route.fidelity) - fidelityRank(b.route.fidelity);
      if (fidelityDelta !== 0) {
        return fidelityDelta;
      }
      const directnessDelta = directnessRank(a.route) - directnessRank(b.route);
      if (directnessDelta !== 0) {
        return directnessDelta;
      }
      return a.index - b.index;
    });
    return indexed[0]?.route;
  },
};

const mockCadRef = {
  getSnapshot: vi.fn(() => ({
    context: {
      rendering: mockRendering,
      evaluation: mockEvaluation,
      capabilities: mockCapabilities,
      activeKernelId: mockActiveKernelId,
      kernelClient: mockKernelClient,
      document: mockDocumentFixture.document,
      entryPath: 'main.ts',
      latestRenderingOutcome: mockLatestRenderingOutcome,
      kernelIssues: mockKernelIssues,
    },
    hasTag: () => false,
  })),
} as unknown as ActorRefFrom<typeof cadMachine>;

const mockHelperCadRef = {
  getSnapshot: vi.fn(() => ({
    context: {
      rendering: mockHelperRendering,
      evaluation: mockEvaluation,
      capabilities: mockCapabilities,
      activeKernelId: mockActiveKernelId,
      kernelClient: mockKernelClient,
      document: mockDocumentFixture.document,
      entryPath: 'helper.ts',
      latestRenderingOutcome: mockLatestRenderingOutcome,
      kernelIssues: mockKernelIssues,
    },
    hasTag: () => false,
  })),
} as unknown as ActorRefFrom<typeof cadMachine>;

const mockGeometryUnits = new Map<string, ActorRefFrom<typeof cadMachine>>();
mockGeometryUnits.set('main.ts', mockCadRef);
const mockProjectSend = vi.fn();
let mockViewSettings: Record<string, { entryPath: string }> = {};
const mockParameterEntries = new Map<string, FileParameterEntry>();
const mockParameterSnapshots = new Map<string, Record<string, unknown>>();
const parameterIdentity = {
  manifestRevision: 'manifest',
};
const mockParameterService = {
  entries: () => mockParameterEntries,
  target: (entry: string, authority = 'browser-filesystem') => ({ authority, root: '/project', entry }),
  snapshot: (entry: string) => mockParameterSnapshots.get(entry),
  // Readers select from the authority actor; this fake replays the stored snapshot to them.
  actor: (entry: string) =>
    mockParameterSnapshots.has(entry)
      ? {
          getSnapshot: () => ({ context: { current: mockParameterSnapshots.get(entry) } }),
          subscribe: () => ({ unsubscribe: () => undefined }),
        }
      : undefined,
  readSettled: vi.fn(async () => undefined),
  resolveTarget: vi.fn(async (target: { entry: string }) => {
    const { entry } = target;
    const record: FileParameterEntry = {
      activeGroup: 'default',
      groups: { default: { values: {} } },
    };
    const snapshot = { entry: record, identity: parameterIdentity };
    mockParameterEntries.set(entry, record);
    mockParameterSnapshots.set(entry, snapshot);
    return snapshot;
  }),
  replaceTargetValues: vi.fn(
    async (target: { entry: string }, _manifest: unknown, { values }: { values: Record<string, JSONValue> }) => {
      const record: FileParameterEntry = {
        activeGroup: 'default',
        groups: { default: { values } },
      };
      mockParameterEntries.set(target.entry, record);
      mockParameterSnapshots.set(target.entry, {
        entry: record,
        identity: parameterIdentity,
      });
    },
  ),
};

vi.mock('#hooks/use-project.js', () => ({
  useProject: () => ({
    projectRef: {
      getSnapshot: vi.fn(() => ({ context: { project: { name: 'test-model' } } })),
      subscribe: vi.fn(() => ({ unsubscribe: vi.fn() })),
      on: vi.fn(() => ({ unsubscribe: vi.fn() })),
      send: mockProjectSend,
    },
    editorRef: {
      getSnapshot: () => ({ context: { viewSettings: mockViewSettings, unitSettings: {} } }),
    },
    geometryUnits: mockGeometryUnits,
    viewRecords: new Map(Object.entries(mockViewSettings)),
    viewGraphics: new Map(),
    viewEntryPaths: new Map(),
    mainEntryPath: 'main.ts',
    parameterService: mockParameterService,
  }),
  useMainGraphics: () => undefined,
}));

vi.mock('@taucad/ui/components/keyboard', () => ({
  useKeybinding: () => ({ formattedKeyCombination: 'Ctrl+D' }),
}));

const mockWriteFiles = vi.fn().mockResolvedValue(undefined);
const mockReadFile = vi.fn<() => Promise<Uint8Array<ArrayBuffer>>>().mockRejectedValue(new Error('File not found'));
const mockExists = vi.fn(async (_path: string) => false);
/** A content service whose preference watch is ready at once and never fires. */
const contentServiceStub = (): unknown => {
  const observed = new ObservationService<FileContentResult>({
    resource: '.tau/export/preferences.json',
    watch: () => ({
      ready: Promise.resolve(),
      closed: new Promise<never>(() => {
        // Never closes.
      }),
      dispose: () => undefined,
    }),
    read: async () =>
      (await mockExists('.tau/export/preferences.json'))
        ? { kind: 'text', content: await mockReadFile() }
        : { kind: 'orphaned' },
  });
  return { observeContent: () => observed };
};

/** Actual preference content owner with an independently mutable provider and watch acknowledgment. */
const preferenceFaultFixture = async () => {
  const path = '.tau/export/preferences.json';
  const provider = new MemoryProvider();
  await provider.writeFile(path, JSON.stringify({ shouldDownload: true, zipMultiple: false }));
  const paths = new WorkspacePathResolver('/project');
  const proxy = withAuthorityDigest(mock<ComposedViewClient>());
  proxy.readFile.mockImplementation(async (absolute) => {
    const relative = paths.toRelativePath(absolute);
    if (relative === undefined) {
      throw new Error(`Unexpected preferences read: ${absolute}`);
    }
    return provider.readFile(relative);
  });
  const closed = Promise.withResolvers<void>();
  const ready = Promise.withResolvers<void>();
  let held = false;
  const channel = new WorkerChangeChannel({
    transport: {
      listen: () => () => undefined,
      watchReady: () => ({
        ready: held ? ready.promise : Promise.resolve(),
        closed: held
          ? new Promise<void>(() => {
              /* The fixture keeps the acknowledged watch open. */
            })
          : closed.promise,
        unsubscribe: () => undefined,
      }),
    },
  });
  const content = new FileContentService({ proxy, paths, channel, refreshGuard: new RefreshGenerationGuard() });
  mockContentService = content;
  return {
    path,
    provider,
    content,
    close: () => {
      held = true;
      closed.resolve();
    },
    release: () => {
      ready.resolve();
    },
  };
};
/** Store preference bytes on disk: the reader checks existence before it reads. */
const storePreferences = (bytes: Uint8Array<ArrayBuffer>): void => {
  mockExists.mockResolvedValue(true);
  mockReadFile.mockResolvedValue(bytes);
};
let mockContentService: unknown = contentServiceStub();
const mockFileManager = {
  writeFiles: mockWriteFiles,
  readFile: mockReadFile,
  exists: mockExists,
  get contentService(): unknown {
    return mockContentService;
  },
};

vi.mock('#hooks/use-file-manager.js', () => ({
  useFileManager: () => mockFileManager,
}));

vi.mock('@taucad/ui/components/sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock('#components/ui/floating-panel.js', () => ({
  FloatingPanel: ({ children }: { children: React.ReactNode }) => <div data-testid='floating-panel'>{children}</div>,
  FloatingPanelContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  FloatingPanelContentBody: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  FloatingPanelContentHeaderActions: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  PaneHeader: ({
    title,
    titleControl,
    actions,
    hasClose = true,
    lead,
    className,
  }: {
    readonly title: string;
    readonly titleControl?: React.ReactNode;
    readonly actions?: React.ReactNode;
    readonly hasClose?: boolean;
    readonly lead?: React.ReactNode;
    readonly className?: string;
  }) => (
    <div data-slot='floating-panel-content-header' data-testid='panel-header' className={className}>
      {lead}
      {titleControl ?? <span>{title}</span>}
      {actions}
      {hasClose ? (
        <button type='button' aria-label={`Close ${title}`}>
          Close
        </button>
      ) : null}
    </div>
  ),
}));

vi.mock('@taucad/ui/components/key-shortcut', () => ({
  KeyShortcut: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}));

vi.mock('@taucad/ui/utils/keys', () => ({
  formatKeyCombination: () => 'Ctrl+D',
}));

vi.mock('@rjsf/core', async (importOriginal) => ({
  ...(await importOriginal<typeof RjsfCore>()),
  default: ({
    schema,
    formData,
    formContext,
    idPrefix,
    onChange,
  }: {
    schema: { properties?: Record<string, unknown> };
    formData: Record<string, unknown>;
    formContext: {
      parameterEdit?: { kind: string; commit?: { target: { authority: string } } };
      parameterManifest?: unknown;
      rootPresentation?: string;
    };
    idPrefix: string;
    onChange: (event: { formData: Record<string, unknown> }) => void;
  }) => (
    <div
      data-testid='rjsf-form'
      data-fields={Object.keys(schema.properties ?? {}).join(',')}
      data-id-prefix={idPrefix}
      data-parameter-authority={formContext.parameterEdit?.commit?.target.authority}
      data-parameter-manifest={formContext.parameterManifest ? 'ready' : 'pending'}
      data-root-presentation={formContext.rootPresentation}
    >
      RJSF Form
      {schema.properties?.['includeEdges'] ? (
        <button
          type='button'
          onClick={() => {
            onChange({ formData: { includeEdges: true } });
          }}
        >
          Enable edges
        </button>
      ) : null}
      {schema.properties?.['mode'] ? (
        <button
          type='button'
          onClick={() => {
            onChange({ formData: { ...formData, mode: formData['mode'] === 'batch' ? 'single' : 'batch' } });
          }}
        >
          Switch mode
        </button>
      ) : null}
    </div>
  ),
}));

vi.mock('@taucad/viewer/parameters/rjsf-theme', () => ({
  widgets: {},
  templates: {},
}));

const { ChatConverter, ExportSchemaForm, readStoredExportPreferences, storedExportPreferences } =
  await import('./chat-converter.js');
const { resolveActiveSchema } = await import('@taucad/workbench-panes/export/export-source');

/**
 * The evaluation with one export per extension the tests' kernels write, as a real evaluation lists its kernel's
 * exports: the Export pane lists only formats an offered export writes, directly or through a transcoder.
 */
function withExports(evaluation: Evaluation): Evaluation {
  if (!evaluation.success) {
    return evaluation;
  }
  const extensions = ['glb', 'gltf', 'step', 'stl', 'usdz', 'webp'] as const;
  return {
    ...evaluation,
    exports: extensions.map((extension) => ({
      id: extension,
      title: extension.toUpperCase(),
      mimeType: 'application/octet-stream',
      extension,
    })),
  };
}

function createCapabilities(overrides?: Partial<CapabilitiesManifest>): CapabilitiesManifest {
  return {
    routes: [
      {
        targetFormat: 'glb',
        kernelId: 'replicad',
        sourceFormat: 'glb',
        fidelity: 'mesh',
        exportOptions: { schema: {}, defaults: {} },
      },
      {
        targetFormat: 'gltf',
        kernelId: 'replicad',
        sourceFormat: 'gltf',
        fidelity: 'mesh',
        exportOptions: { schema: {}, defaults: {} },
      },
      {
        targetFormat: 'stl',
        kernelId: 'replicad',
        sourceFormat: 'stl',
        fidelity: 'mesh',
        exportOptions: {
          schema: { type: 'object', properties: { binary: { type: 'boolean', default: true } } },
          defaults: { binary: true },
        },
      },
      {
        targetFormat: 'step',
        kernelId: 'replicad',
        sourceFormat: 'step',
        fidelity: 'brep',
        exportOptions: {
          schema: {
            type: 'object',
            properties: { assemblyMode: { type: 'string', enum: ['single', 'assembly'], default: 'single' } },
          },
          defaults: { assemblyMode: 'single' },
        },
      },
      {
        targetFormat: 'usdz',
        kernelId: 'replicad',
        sourceFormat: 'glb',
        transcoderId: 'converter',
        fidelity: 'mesh',
        exportOptions: { schema: {}, defaults: {} },
      },
      {
        targetFormat: 'obj',
        kernelId: 'replicad',
        sourceFormat: 'glb',
        transcoderId: 'converter',
        fidelity: 'mesh',
        exportOptions: { schema: {}, defaults: {} },
      },
    ],
    renderCapabilities: {},
    ...overrides,
    registrations: overrides?.registrations ?? [],
  };
}

const imageRoute = (): ExportRoute => ({
  targetFormat: 'webp',
  kernelId: 'replicad',
  sourceFormat: 'glb',
  transcoderId: 'render',
  fidelity: 'mesh',
  exportOptions: {
    schema: {
      anyOf: [
        {
          type: 'object',
          title: 'Single',
          properties: {
            mode: { type: 'string', enum: ['single'], default: 'single' },
            width: { type: 'number', default: 768 },
            height: { type: 'number', default: 432 },
            quality: { type: 'number', default: 1 },
            lineWidth: { type: 'number', default: 3 },
            background: { type: 'string' },
            label: { type: 'string' },
            axes: { type: 'boolean', default: false },
            scaleBar: { type: 'boolean', default: false },
            camera: { type: 'object' },
          },
          required: ['mode'],
          additionalProperties: false,
        },
        {
          type: 'object',
          title: 'Batch',
          properties: {
            mode: { type: 'string', enum: ['batch'] },
            width: { type: 'number', default: 768 },
            height: { type: 'number', default: 432 },
            quality: { type: 'number', default: 1 },
            lineWidth: { type: 'number', default: 3 },
            background: { type: 'string' },
            axes: { type: 'boolean', default: false },
            scaleBar: { type: 'boolean', default: false },
            views: { type: 'array', items: { type: 'object' } },
          },
          required: ['mode', 'views'],
          additionalProperties: false,
        },
      ],
    },
    defaults: { mode: 'single', width: 768, lineWidth: 3 },
  },
});

// Cmdk scrolls focused items into view; jsdom does not ship `scrollIntoView`.
globalThis.HTMLElement.prototype.scrollIntoView = vi.fn();

const formatOption = (format: string): HTMLElement | undefined =>
  document.querySelector<HTMLElement>(`[cmdk-item][data-value="${format}"]`) ?? undefined;

const optionValues = (): Array<string | undefined> =>
  [...document.querySelectorAll<HTMLElement>('[cmdk-item]:not([data-combobox-part])')].map(
    (option) => option.dataset['value'],
  );

/** Pick an export format, through "More formats" when it is not a common one. */
const selectFormat = (format: string): void => {
  fireEvent.click(screen.getByRole('button', { name: 'Export format' }));
  if (!formatOption(format)) {
    fireEvent.click(screen.getByRole('option', { name: /^More formats/u }));
  }
  const option = formatOption(format);
  if (!option) {
    throw new Error(`The format picker does not offer ${format}`);
  }
  fireEvent.click(option);
};

const openExportOptions = (): HTMLElement => {
  const trigger = screen.getByRole('button', { name: /^Export options/u });
  fireEvent.click(trigger);
  return trigger;
};

describe('ChatConverter', () => {
  it('should preserve non-mode root unions instead of treating them as image modes', () => {
    const schema = {
      type: 'object',
      anyOf: [{ properties: { value: { type: 'string' } } }, { properties: { value: { type: 'number' } } }],
    } satisfies JSONSchema7;

    expect(resolveActiveSchema(schema, {}, {})).toEqual({ schema, defaults: {} });
  });

  it('should resolve a required non-mode discriminator without coercing an unknown value', () => {
    const schema: JSONSchema7 = {
      type: 'object',
      properties: { shared: { type: 'number' } },
      oneOf: [
        {
          properties: { algorithm: { const: 'steady' }, iterations: { type: 'number', default: 10 } },
          required: ['algorithm'],
        },
        {
          properties: { algorithm: { const: 'transient' }, duration: { type: 'number', default: 5 } },
          required: ['algorithm'],
        },
      ],
    };

    expect(resolveActiveSchema(schema, { algorithm: 'transient' }, { algorithm: 'steady', shared: 1 })).toMatchObject({
      defaults: { algorithm: 'transient', duration: 5, shared: 1 },
      schema: {
        properties: { algorithm: { default: 'transient' }, duration: { default: 5 }, shared: { type: 'number' } },
      },
    });
    expect(resolveActiveSchema(schema, { algorithm: 'future' }, { algorithm: 'steady' })).toEqual({
      schema,
      defaults: { algorithm: 'steady' },
    });
  });

  it('should resolve a discriminator supplied by a branch default', () => {
    const schema: JSONSchema7 = {
      anyOf: [
        { properties: { mode: { enum: ['single'], default: 'single' }, camera: { type: 'object' } } },
        { properties: { mode: { enum: ['batch'] }, views: { type: 'array' } }, required: ['mode'] },
      ],
    };

    expect(resolveActiveSchema(schema, {}, { mode: 'single' }).schema).toMatchObject({
      properties: { mode: { default: 'single' }, camera: { type: 'object' } },
    });
  });

  it('should keep configuration paths collision-safe and stable across schema revisions', async () => {
    const resolved: Parameters<typeof compileExportConfigurationManifest>[2] = {
      schema: { type: 'object', properties: { tolerance: { type: 'number' } } },
      defaults: {},
    };
    const [slash, underscore, revised] = await Promise.all([
      compileExportConfigurationManifest('a/b', 'export/stl', resolved),
      compileExportConfigurationManifest('a_b', 'export/stl', resolved),
      compileExportConfigurationManifest('a/b', 'export/stl', {
        ...resolved,
        defaults: { tolerance: 0.1 },
      }),
    ]);

    expect(slash.entryPath).not.toBe(underscore.entryPath);
    expect(revised.entryPath).toBe(slash.entryPath);
    expect(revised.manifest.identity.dependency).not.toBe(slash.manifest.identity.dependency);
  });

  beforeEach(() => {
    vi.clearAllMocks();
    // The Export pane remembers the last used format across projects; each test starts with none.
    globalThis.localStorage.clear();
    mockDocumentFixture = createMockRuntimeDocument();
    vi.mocked(mockDocumentFixture.document.export).mockResolvedValue({
      success: true,
      exportId: 'glb',
      evaluationId: mockDocumentFixture.evaluation.id,
      files: [{ bytes: new Uint8Array([1, 2, 3]), name: 'model.glb', mimeType: 'model/gltf-binary' }],
      issues: [],
    });
    vi.mocked(awaitFreshRender).mockImplementation(async (actor) => actor.getSnapshot());
    mockRendering = mockDocumentFixture.rendering;
    mockEvaluation = withExports(mockDocumentFixture.evaluation);
    if (!mockRendering.success) {
      throw new Error('The document fixture must render successfully');
    }
    mockHelperRendering = {
      ...mockRendering,
      artifact: { mimeType: 'model/gltf-binary', content: new Uint8Array([2]) },
    };
    mockCapabilities = createCapabilities();
    mockActiveKernelId = 'replicad';
    mockLatestRenderingOutcome = 'success';
    mockKernelIssues = new Map();
    mockContentService = contentServiceStub();
    mockReadFile.mockRejectedValue(new Error('File not found'));
    mockExists.mockResolvedValue(false);
    mockGeometryUnits.clear();
    mockGeometryUnits.set('main.ts', mockCadRef);
    mockViewSettings = {};
    mockParameterEntries.clear();
    mockParameterSnapshots.clear();
  });

  it('should name its title and Close after the Export surface, as its tooltip does (I6)', () => {
    render(<ChatConverter isExpanded />);

    expect(screen.getByRole('button', { name: 'Close Export' })).toBeInTheDocument();
    expect(screen.queryByText('Exporter')).not.toBeInTheDocument();
  });

  it('should retain export recovery in the mounted panel after its error toast is gone', async () => {
    const fixture = await preferenceFaultFixture();
    const view = render(<ChatConverter isExpanded />);
    try {
      await waitFor(() => {
        expect(fixture.content.observeContent(fixture.path).getSnapshot().status).toBe('ready');
      });
      await act(async () => {
        fixture.close();
      });
      // This panel has no mounted Toaster: recovery must remain in the owning surface.
      vi.mocked(toast.error).mockClear();
      fireEvent.click(screen.getByRole('checkbox', { name: 'Download to disk' }));
      expect(mockWriteFiles).not.toHaveBeenCalled();
      fireEvent.click(await within(view.container).findByRole('button', { name: 'Retry export settings' }));
      await fixture.provider.writeFile(
        fixture.path,
        JSON.stringify({ shouldDownload: true, shouldSaveToProject: true, zipMultiple: true }),
      );
      expect(screen.getByRole('checkbox', { name: 'Download to disk' })).not.toBeChecked();
      expect(mockWriteFiles).not.toHaveBeenCalled();
      await act(async () => {
        fixture.release();
      });
      await waitFor(() => {
        expect(screen.getByRole('checkbox', { name: 'Save to project' })).toBeChecked();
        expect(mockWriteFiles).toHaveBeenCalledOnce();
      });
      expect(screen.getByRole('checkbox', { name: 'Download to disk' })).not.toBeChecked();
      expect(within(view.container).queryByRole('button', { name: 'Retry export settings' })).toBeNull();
    } finally {
      view.unmount();
      fixture.content.dispose();
    }
  });

  it('should retry a failed export settings write without replacing its pending local patch', async () => {
    const fixture = await preferenceFaultFixture();
    mockWriteFiles.mockRejectedValueOnce(new Error('Settings disk unavailable'));
    mockWriteFiles.mockImplementation(async (files: Record<string, { content: Uint8Array<ArrayBuffer> }>) => {
      await fixture.provider.writeFile(fixture.path, files[fixture.path]!.content);
    });
    const view = render(<ChatConverter isExpanded />);
    try {
      await waitFor(() => {
        expect(fixture.content.observeContent(fixture.path).getSnapshot().status).toBe('ready');
      });
      fireEvent.click(screen.getByRole('checkbox', { name: 'Download to disk' }));
      await waitFor(() => {
        expect(mockWriteFiles).toHaveBeenCalledOnce();
      });
      expect(screen.getByRole('checkbox', { name: 'Download to disk' })).not.toBeChecked();
      await fixture.provider.writeFile(
        fixture.path,
        JSON.stringify({ shouldDownload: true, shouldSaveToProject: true, zipMultiple: true }),
      );
      fireEvent.click(await within(view.container).findByRole('button', { name: 'Retry export settings' }));
      await waitFor(() => {
        expect(mockWriteFiles).toHaveBeenCalledTimes(2);
      });
      expect(JSON.parse(new TextDecoder().decode(await fixture.provider.readFile(fixture.path)))).toMatchObject({
        shouldDownload: false,
        shouldSaveToProject: true,
        zipMultiple: true,
      });
      await waitFor(() => {
        expect(within(view.container).queryByRole('button', { name: 'Retry export settings' })).toBeNull();
      });
    } finally {
      view.unmount();
      fixture.content.dispose();
      mockWriteFiles.mockResolvedValue(undefined);
    }
  });

  it('binds provider configuration RJSF forms to the checked parameter owner without a CAD actor', async () => {
    render(
      <ExportSchemaForm
        idPrefix='provider-test'
        provider='replicad'
        configuration='export/stl/options'
        parameterOwner={{
          // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- bounded fake covers the form's target methods.
          parameterService: mockParameterService as unknown as ParameterSetService,
        }}
        label='Format'
        shouldShowLabel
        resolved={{
          schema: {
            type: 'object',
            properties: { tolerance: { type: 'number', default: 0.1 } },
          },
          defaults: { tolerance: 0.1 },
        }}
        value={{}}
        onChange={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('rjsf-form')).toHaveAttribute('data-parameter-authority', 'provider-configuration');
      expect(screen.getByTestId('rjsf-form')).toHaveAttribute('data-parameter-manifest', 'ready');
    });
    expect(mockParameterService.resolveTarget).toHaveBeenCalledOnce();
  });

  it('should show empty state when no geometry is rendered', () => {
    mockRendering = undefined;
    render(<ChatConverter isExpanded />);
    expect(screen.getByText('No geometry to export for this file')).toBeDefined();
  });

  it('should export a successful document that offers no view', async () => {
    mockRendering = undefined;
    const evaluation = withExports(mockDocumentFixture.evaluation);
    if (!evaluation.success) {
      throw new Error('The document fixture must evaluate successfully');
    }
    mockEvaluation = { ...evaluation, views: [] };
    render(<ChatConverter isExpanded />);
    selectFormat('glb');
    fireEvent.click(screen.getByRole('button', { name: /export glb/i }));
    await waitFor(() => {
      expect(mockDocumentFixture.document.export).toHaveBeenCalledWith('glb', { options: {} });
    });
  });

  it('should report the first export with the kernel that produced it (M3)', async () => {
    render(<ChatConverter isExpanded />);
    selectFormat('glb');
    fireEvent.click(screen.getByRole('button', { name: /export glb/i }));
    await waitFor(() => {
      expect(reportFirstExport).toHaveBeenCalledExactlyOnceWith({ kernel: 'replicad' });
    });
  });

  it('should not report an export that produced no file', async () => {
    vi.mocked(mockDocumentFixture.document.export).mockResolvedValue({
      success: false,
      exportId: 'glb',
      evaluationId: mockDocumentFixture.evaluation.id,
      issues: [],
    } as unknown as Awaited<ReturnType<typeof mockDocumentFixture.document.export>>);
    render(<ChatConverter isExpanded />);
    selectFormat('glb');
    fireEvent.click(screen.getByRole('button', { name: /export glb/i }));
    await waitFor(() => {
      expect(mockDocumentFixture.document.export).toHaveBeenCalledWith('glb', { options: {} });
    });
    expect(reportFirstExport).not.toHaveBeenCalled();
  });

  it('should identify the export source when only one geometry unit exists', () => {
    render(<ChatConverter isExpanded />);

    expect(screen.getByRole('region', { name: 'Source' })).toHaveTextContent('main.ts');
    expect(screen.getByText('File to export')).toBeDefined();
  });

  it('should keep the geometry unit selector visible when the selected file has no geometry', () => {
    mockRendering = undefined;
    mockGeometryUnits.set('helper.ts', mockHelperCadRef);

    render(<ChatConverter isExpanded />);

    expect(screen.getByText('File to export')).toBeDefined();
    expect(screen.getByText('No geometry to export for this file')).toBeDefined();
    expect(screen.queryByRole('button', { name: /glb/i })).toBeNull();
  });

  it('offers a hidden restored viewer file and admits its unit when selected for export', async () => {
    const { scrollIntoView } = Element.prototype;
    Element.prototype.scrollIntoView = vi.fn();
    mockViewSettings = { hiddenView: { entryPath: 'helper.ts' } };
    try {
      render(<ChatConverter isExpanded />);

      fireEvent.click(screen.getByRole('button', { name: /main\.ts/i }));
      fireEvent.click(await screen.findByText('helper.ts'));

      expect(mockProjectSend).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'claimGeometryUnit', entryPath: 'helper.ts', operationTimeout: undefined }),
      );
    } finally {
      Element.prototype.scrollIntoView = scrollIntoView;
    }
  });

  it('claims the selected unit only while the exporter is shown', async () => {
    const view = render(<ChatConverter isExpanded={false} />);
    expect(mockProjectSend).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'claimGeometryUnit' }));

    view.rerender(<ChatConverter isExpanded />);
    const claim = mockProjectSend.mock.calls.find(([event]) => event.type === 'claimGeometryUnit')?.[0] as unknown as {
      claimId: string;
      entryPath: string;
    };
    expect(claim.entryPath).toBe('main.ts');
    expect(typeof claim.claimId).toBe('string');

    view.rerender(<ChatConverter isExpanded={false} />);
    expect(mockProjectSend).toHaveBeenCalledWith({ type: 'releaseGeometryUnit', claimId: claim.claimId });
  });

  it('holds a separate export claim after hide and waits for the resumed render', async () => {
    let resolveFresh: (snapshot: Awaited<ReturnType<typeof awaitFreshRender>>) => void = () => undefined;
    vi.mocked(awaitFreshRender).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveFresh = resolve;
      }),
    );
    const view = render(<ChatConverter isExpanded />);
    selectFormat('glb');
    const beforeExport = mockProjectSend.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: /export glb/i }));
    const operationClaim = mockProjectSend.mock.calls
      .slice(beforeExport)
      .map(([event]) => event as { type: string; claimId: string; entryPath?: string })
      .find((event) => event.type === 'claimGeometryUnit');
    expect(operationClaim?.entryPath).toBe('main.ts');

    view.rerender(<ChatConverter isExpanded={false} />);
    expect(mockProjectSend).not.toHaveBeenCalledWith({ type: 'releaseGeometryUnit', claimId: operationClaim?.claimId });
    expect(mockDocumentFixture.document.export).not.toHaveBeenCalled();

    resolveFresh(mockCadRef.getSnapshot());
    await waitFor(() => {
      expect(mockDocumentFixture.document.export).toHaveBeenCalledWith('glb', { options: {} });
      expect(mockProjectSend).toHaveBeenCalledWith({ type: 'releaseGeometryUnit', claimId: operationClaim?.claimId });
    });
  });

  it('refuses retained geometry and client after the latest CAD render fails', async () => {
    mockLatestRenderingOutcome = 'failure';
    mockKernelIssues = new Map([
      ['main.ts', [{ message: 'radius must be positive', code: 'RUNTIME', type: 'runtime', severity: 'error' }]],
    ]);
    render(<ChatConverter isExpanded />);
    selectFormat('glb');
    const beforeExport = mockProjectSend.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: /export glb/i }));

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('radius must be positive');
    });
    expect(mockDocumentFixture.document.export).not.toHaveBeenCalled();
    const operationClaim = mockProjectSend.mock.calls
      .slice(beforeExport)
      .map(([event]) => event as { type: string; claimId: string })
      .find((event) => event.type === 'claimGeometryUnit');
    expect(operationClaim).toBeDefined();
    expect(mockProjectSend).toHaveBeenCalledWith({ type: 'releaseGeometryUnit', claimId: operationClaim?.claimId });
  });

  it('should derive formats solely from manifest routes', () => {
    mockCapabilities = createCapabilities({
      routes: [
        {
          targetFormat: 'glb',
          kernelId: 'replicad',
          sourceFormat: 'glb',
          fidelity: 'mesh',
          exportOptions: { schema: {}, defaults: {} },
        },
        {
          targetFormat: 'step',
          kernelId: 'replicad',
          sourceFormat: 'step',
          fidelity: 'brep',
          exportOptions: { schema: {}, defaults: {} },
        },
      ],
    });
    render(<ChatConverter isExpanded />);

    fireEvent.click(screen.getByRole('button', { name: 'Export format' }));
    expect(optionValues()).toEqual(['step', 'glb']);
    expect(screen.queryByRole('option', { name: /^More formats/u })).toBeNull();
  });

  it('should list each export of a shared extension and export the chosen one by its ID', async () => {
    const csvRoute = {
      targetFormat: 'csv',
      kernelId: 'replicad',
      sourceFormat: 'csv',
      fidelity: 'mesh',
      exportOptions: { schema: {}, defaults: {} },
    } as const;
    mockCapabilities = createCapabilities({ routes: [...createCapabilities().routes, csvRoute] });
    const evaluation = withExports(mockDocumentFixture.evaluation);
    if (!evaluation.success) {
      throw new Error('The document fixture must evaluate successfully');
    }
    mockEvaluation = {
      ...evaluation,
      exports: [
        ...evaluation.exports,
        { id: 'bom', title: 'Bill of materials', mimeType: 'text/csv', extension: 'csv' },
        { id: 'pnp', title: 'Pick-and-place', mimeType: 'text/csv', extension: 'csv' },
      ],
    };
    render(<ChatConverter isExpanded />);

    fireEvent.click(screen.getByRole('button', { name: 'Export format' }));
    fireEvent.click(screen.getByRole('option', { name: /^More formats/u }));
    expect(formatOption('csv')).toBeUndefined();
    expect(formatOption('bom')?.textContent).toMatch(/csv\s*Bill of materials/iu);
    fireEvent.click(formatOption('pnp')!);
    fireEvent.click(screen.getByRole('button', { name: 'Export Pick-and-place (.csv)' }));

    await waitFor(() => {
      expect(mockDocumentFixture.document.export).toHaveBeenCalledWith('pnp', { options: {} });
    });
  });

  it('should list common formats by fidelity and the rest under More formats', () => {
    render(<ChatConverter isExpanded />);
    fireEvent.click(screen.getByRole('button', { name: 'Export format' }));
    expect(screen.getAllByText(/^(BREP|Mesh)$/).map((heading) => heading.textContent)).toEqual(['BREP', 'Mesh']);
    expect(optionValues()).toEqual(['step', 'glb', 'obj', 'stl', 'usdz']);

    fireEvent.click(screen.getByRole('option', { name: /^More formats/u }));
    expect(formatOption('gltf')).toBeDefined();
  });

  it('should show download-to-disk toggle defaulting to checked', () => {
    render(<ChatConverter isExpanded />);
    const downloadCheckbox = screen.getByLabelText('Download to disk');
    expect(downloadCheckbox).toBeDefined();
  });

  it('should show save-to-project toggle', () => {
    render(<ChatConverter isExpanded />);
    const saveCheckbox = screen.getByLabelText('Save to project');
    expect(saveCheckbox).toBeDefined();
  });

  it('should disable export button when no format is selected', () => {
    const { container } = render(<ChatConverter isExpanded />);
    const button = screen.getByRole('button', { name: /select a format to export/i });
    expect(button).toBeDefined();
    expect((button as HTMLButtonElement).disabled).toBe(true);

    const scrollBody = container.querySelector('[data-slot="export-scroll-body"]');
    const actionFooter = container.querySelector('[data-slot="export-action-footer"]');
    const destination = container.querySelector('section[aria-label="Destination"]');
    expect(scrollBody).not.toBeNull();
    expect(actionFooter).not.toBeNull();
    expect(scrollBody?.contains(actionFooter)).toBe(true);
    expect(destination?.contains(actionFooter)).toBe(true);
    expect(actionFooter?.querySelectorAll('button')).toHaveLength(1);
  });

  it('should enable format selection from the picker', () => {
    render(<ChatConverter isExpanded />);
    const picker = screen.getByRole('button', { name: 'Export format' });
    expect(picker).toHaveTextContent('Select a format');

    selectFormat('glb');

    expect(picker).toMatchTextContent(/glb/i);

    const exportButton = screen.getByRole('button', { name: /export glb/i });
    expect(exportButton).toBeDefined();
    expect((exportButton as HTMLButtonElement).disabled).toBe(false);
  });

  it('should collapse export options by default and allow expanding them', async () => {
    render(<ChatConverter isExpanded />);

    selectFormat('stl');

    expect(screen.queryByTestId('rjsf-form')).toBeNull();
    const optionsTrigger = openExportOptions();
    expect(optionsTrigger).toHaveAttribute('aria-expanded', 'true');
    const form = await screen.findByTestId('rjsf-form');
    expect(form.dataset['idPrefix']).toBe('///root-stl-options');
    expect(form.dataset['rootPresentation']).toBe('embedded');

    fireEvent.click(optionsTrigger);
    expect(screen.queryByTestId('rjsf-form')).toBeNull();
  });

  it('should not render RJSF form when format without schema is selected', () => {
    render(<ChatConverter isExpanded />);

    selectFormat('glb');

    expect(screen.queryByTestId('rjsf-form')).toBeNull();
  });

  it('should replace the selected format and start its options collapsed', async () => {
    render(<ChatConverter isExpanded />);

    selectFormat('stl');
    openExportOptions();
    const stlForm = await screen.findByTestId('rjsf-form');
    expect(stlForm.dataset['idPrefix']).toBe('///root-stl-options');

    selectFormat('step');
    expect(screen.getByRole('button', { name: /^Export options/u })).toHaveAttribute('aria-expanded', 'false');
    openExportOptions();
    const stepForm = await screen.findByTestId('rjsf-form');
    expect(stepForm.dataset['idPrefix']).toBe('///root-step-options');
    expect(screen.getAllByTestId('rjsf-form')).toHaveLength(1);
    expect(screen.getByRole('button', { name: /export step/i })).toBeDefined();
  });

  it('should render route-scoped content independently and submit it at the top level', async () => {
    mockCapabilities = createCapabilities({
      routes: [
        {
          targetFormat: 'webp',
          kernelId: 'replicad',
          sourceFormat: 'glb',
          transcoderId: 'render',
          fidelity: 'mesh',
          exportOptions: { schema: {}, defaults: {} },
          content: {
            schema: {
              type: 'object',
              properties: { includeEdges: { type: 'boolean' } },
              additionalProperties: false,
            },
            defaults: { includeEdges: false },
          },
        },
      ],
    });
    render(<ChatConverter isExpanded />);

    selectFormat('webp');
    openExportOptions();
    const contentForm = await screen.findByTestId('rjsf-form');
    expect(screen.getByRole('region', { name: 'Content' })).toBeDefined();
    expect(screen.queryByRole('heading', { name: 'Content' })).toBeNull();
    expect(contentForm.dataset['fields']).toBe('includeEdges');
    expect(screen.getByRole('button', { name: /export options defaults/i })).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: 'Enable edges' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /export options modified/i })).toBeDefined();
    });
    fireEvent.click(screen.getByRole('button', { name: /export webp/i }));

    await vi.waitFor(() => {
      expect(mockDocumentFixture.document.export).toHaveBeenCalledWith('webp', {
        content: { includeEdges: true },
        options: {},
      });
    });
  });

  it('should label Content and Format options only when both schemas are present', async () => {
    mockCapabilities = createCapabilities({
      routes: [
        {
          targetFormat: 'webp',
          kernelId: 'replicad',
          sourceFormat: 'glb',
          transcoderId: 'render',
          fidelity: 'mesh',
          exportOptions: {
            schema: { type: 'object', properties: { quality: { type: 'number' } } },
            defaults: { quality: 1 },
          },
          content: {
            schema: { type: 'object', properties: { includeEdges: { type: 'boolean' } } },
            defaults: { includeEdges: false },
          },
        },
      ],
    });

    render(<ChatConverter isExpanded />);
    selectFormat('webp');
    openExportOptions();

    await waitFor(() => {
      expect(screen.getAllByTestId('rjsf-form')).toHaveLength(2);
    });
    expect(screen.getByRole('heading', { name: 'Content' })).toBeDefined();
    expect(screen.getByRole('heading', { name: 'Format options' })).toBeDefined();
  });

  it.each([
    ['X1C', bambuMachine],
    ['A1 mini', bambuA1MiniMachine],
  ])('compiles the %s submission form, external spool slot included', async (_name, machine) => {
    const { jobs } = machine().manifest;
    if (jobs.type !== 'supported') {
      throw new Error('A Bambu printer takes jobs.');
    }
    const { manifest } = await compileExportConfigurationManifest('bambu', 'machine.submission', {
      schema: jobs.submission.legacyProjection.inputSchema as JSONSchema7,
      defaults: {},
    });

    expect(Object.keys(manifest.bindings)).toContain('/expectedMaterials/*/slot');
  });

  it('compiles the units the image exporter declares into the checked manifest', async () => {
    const { manifest } = await compileExportConfigurationManifest('image', 'webp', {
      schema: toJSONSchema(imageEdgeSchemas.webp, { target: 'draft-7', io: 'input' }) as JSONSchema7,
      defaults: imageEdgeSchemas.webp.parse({}),
    });

    for (const pointer of ['/width', '/height', '/lineWidth']) {
      expect(manifest.bindings[pointer]).toMatchObject({ unit: '1', symbol: 'px', space: 'linear' });
    }
    expect(manifest.bindings['/camera/projection/verticalFieldOfView']).toMatchObject({
      unit: 'deg',
      quantityKind: 'http://qudt.org/vocab/quantitykind/PlaneAngle',
      space: 'linear',
    });
    for (const pointer of ['/camera/projection/zoom', '/quality', '/camera/margin']) {
      expect(manifest.bindings[pointer]).toMatchObject({
        unit: '1',
        quantityKind: 'http://qudt.org/vocab/quantitykind/DimensionlessRatio',
        space: 'linear',
      });
    }
  });

  it('adds no unit the producer did not declare, whatever the field is called', async () => {
    const { manifest } = await compileExportConfigurationManifest('mock', 'export/mock/options', {
      schema: { type: 'object', properties: { width: { type: 'number' }, quality: { type: 'number' } } },
      defaults: {},
    });

    expect(manifest.bindings['/width']?.unit).toBeUndefined();
    expect(manifest.bindings['/quality']?.unit).toBeUndefined();
  });

  it('produces a re-admissible manifest from the real image exporter schema', async () => {
    const schema = toJSONSchema(imageEdgeSchemas.png, { target: 'draft-7', io: 'input' }) as JSONSchema7;
    const compiled = await compileExportConfigurationManifest('replicad+image', 'export/png/options', {
      schema,
      defaults: imageEdgeSchemas.png.parse({}),
    });

    await expect(admitParameterManifest(compiled.manifest)).resolves.toEqual(compiled.manifest);
  });

  it('should expose one mode field and switch image branch fields without retaining single camera keys', async () => {
    mockCapabilities = createCapabilities({ routes: [imageRoute()] });
    render(<ChatConverter isExpanded />);

    selectFormat('webp');
    openExportOptions();
    const form = await screen.findByTestId('rjsf-form');
    expect(form.dataset['fields']).toBe('mode,width,height,quality,lineWidth,background,label,axes,scaleBar,camera');

    fireEvent.click(screen.getByRole('button', { name: 'Switch mode' }));
    await waitFor(() => {
      expect(screen.getByTestId('rjsf-form').dataset['fields']).toBe(
        'mode,width,height,quality,lineWidth,background,axes,scaleBar,views',
      );
    });

    fireEvent.click(screen.getByRole('button', { name: /export webp/i }));
    await vi.waitFor(() => {
      expect(mockDocumentFixture.document.export).toHaveBeenCalledWith('webp', {
        options: { mode: 'batch' },
      });
    });
  });

  it('should pass format options when exporting', async () => {
    render(<ChatConverter isExpanded />);

    selectFormat('glb');

    const exportButton = screen.getByRole('button', { name: /export glb/i });
    fireEvent.click(exportButton);

    await vi.waitFor(() => {
      expect(mockDocumentFixture.document.export).toHaveBeenCalledWith('glb', { options: {} });
    });
  });

  it('exports the checked configuration record, not the stale preference mirror', async () => {
    const resolveTarget = mockParameterService.resolveTarget.getMockImplementation()!;
    mockParameterService.resolveTarget.mockImplementation(async (target: { entry: string }) => {
      const snapshot = await resolveTarget(target);
      if (!target.entry.includes('export_stl_options')) {
        return snapshot;
      }
      // Another client changed the record while this converter was closed.
      const record: FileParameterEntry = {
        activeGroup: 'default',
        groups: { default: { values: { binary: false } } },
      };
      const changed = { entry: record, identity: parameterIdentity };
      mockParameterEntries.set(target.entry, record);
      mockParameterSnapshots.set(target.entry, changed);
      return changed;
    });
    try {
      render(<ChatConverter isExpanded />);
      selectFormat('stl');
      fireEvent.click(screen.getByRole('button', { name: /export stl/i }));
      await vi.waitFor(() => {
        expect(mockDocumentFixture.document.export).toHaveBeenCalledWith('stl', { options: { binary: false } });
      });
    } finally {
      mockParameterService.resolveTarget.mockImplementation(resolveTarget);
    }
  });

  it('should persist every dependent artifact when saving one format to the project', async () => {
    vi.mocked(mockDocumentFixture.document.export).mockResolvedValueOnce({
      success: true,
      exportId: 'gltf',
      evaluationId: mockDocumentFixture.evaluation.id,
      files: [
        { bytes: new Uint8Array([1]), name: 'model.gltf', mimeType: 'model/gltf+json' },
        { bytes: new Uint8Array([2]), name: 'buffers/model.bin', mimeType: 'application/octet-stream' },
      ],
      issues: [],
    });
    render(<ChatConverter isExpanded />);

    selectFormat('gltf');
    fireEvent.click(screen.getByLabelText('Download to disk'));
    fireEvent.click(screen.getByLabelText('Save to project'));
    fireEvent.click(screen.getByRole('button', { name: /export gltf/i }));

    const primaryPath = 'exports/model.gltf';
    const companionPath = 'exports/buffers/model.bin';
    await vi.waitFor(() => {
      expect(mockWriteFiles).toHaveBeenCalledWith({
        [primaryPath]: { content: new Uint8Array([1]) },
        [companionPath]: { content: new Uint8Array([2]) },
      });
    });
  });

  it('should show "Select a destination" when both toggles are unchecked', () => {
    render(<ChatConverter isExpanded />);

    selectFormat('glb');

    const downloadToggle = screen.getByLabelText('Download to disk');
    fireEvent.click(downloadToggle);

    const button = screen.getByRole('button', { name: /select a destination/i });
    expect(button).toBeDefined();
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });

  describe('kernel-aware route selection', () => {
    it('should return empty formats when activeKernelId is undefined', () => {
      mockActiveKernelId = undefined;
      mockCapabilities = createCapabilities();
      render(<ChatConverter isExpanded />);

      expect(screen.queryByRole('button', { name: /glb/i })).toBeNull();
      expect(screen.queryByRole('button', { name: /stl/i })).toBeNull();
      expect(screen.queryByRole('button', { name: /step/i })).toBeNull();
      expect(screen.getByText('Export formats are still loading')).toBeDefined();
      expect(screen.getByRole('status', { name: 'Export formats are still loading' })).toHaveAttribute(
        'aria-busy',
        'true',
      );
      expect(screen.getByRole('region', { name: 'Source' })).toHaveTextContent('main.ts');
    });

    it('should show only replicad routes when activeKernelId is replicad', () => {
      mockActiveKernelId = 'replicad';
      mockCapabilities = createCapabilities({
        routes: [
          {
            targetFormat: 'stl',
            kernelId: 'replicad',
            sourceFormat: 'stl',
            fidelity: 'mesh',
            exportOptions: {
              schema: { type: 'object', properties: { binary: { type: 'boolean', default: true } } },
              defaults: { binary: true },
            },
          },
          {
            targetFormat: 'stl',
            kernelId: 'openrscad',
            sourceFormat: 'stl',
            fidelity: 'mesh',
            exportOptions: {
              schema: { type: 'object', properties: { segments: { type: 'number' } } },
              defaults: { segments: 32 },
            },
          },
          {
            targetFormat: 'step',
            kernelId: 'replicad',
            sourceFormat: 'step',
            fidelity: 'brep',
            exportOptions: { schema: {}, defaults: {} },
          },
        ],
      });

      render(<ChatConverter isExpanded />);

      fireEvent.click(screen.getByRole('button', { name: 'Export format' }));
      expect(formatOption('stl')).toBeDefined();
      expect(formatOption('step')).toBeDefined();
    });

    it('should show only OpenRSCAD routes when activeKernelId is openrscad', () => {
      mockActiveKernelId = 'openrscad';
      mockCapabilities = createCapabilities({
        routes: [
          {
            targetFormat: 'step',
            kernelId: 'replicad',
            sourceFormat: 'step',
            fidelity: 'brep',
            exportOptions: { schema: {}, defaults: {} },
          },
          {
            targetFormat: 'stl',
            kernelId: 'openrscad',
            sourceFormat: 'stl',
            fidelity: 'mesh',
            exportOptions: {
              schema: { type: 'object', properties: { segments: { type: 'number' } } },
              defaults: { segments: 32 },
            },
          },
        ],
      });

      render(<ChatConverter isExpanded />);

      fireEvent.click(screen.getByRole('button', { name: 'Export format' }));
      expect(formatOption('stl')).toBeDefined();
      expect(formatOption('step')).toBeUndefined();
    });

    it('should prefer direct route over transcoded for same format and fidelity', () => {
      mockActiveKernelId = 'replicad';
      mockCapabilities = createCapabilities({
        routes: [
          {
            targetFormat: 'usdz',
            kernelId: 'replicad',
            sourceFormat: 'glb',
            transcoderId: 'converter',
            fidelity: 'mesh',
            exportOptions: {
              schema: { type: 'object', properties: { quality: { type: 'number' } } },
              defaults: { quality: 0.5 },
            },
          },
          {
            targetFormat: 'usdz',
            kernelId: 'replicad',
            sourceFormat: 'usdz',
            fidelity: 'mesh',
            exportOptions: { schema: {}, defaults: {} },
          },
        ],
      });

      render(<ChatConverter isExpanded />);

      selectFormat('usdz');

      expect(screen.queryByTestId('rjsf-form')).toBeNull();
    });

    it('should prefer brep over mesh regardless of route type', async () => {
      mockActiveKernelId = 'replicad';
      mockCapabilities = createCapabilities({
        routes: [
          {
            targetFormat: 'step',
            kernelId: 'replicad',
            sourceFormat: 'step',
            fidelity: 'mesh',
            exportOptions: {
              schema: {
                type: 'object',
                properties: { a: { type: 'string' }, b: { type: 'string' }, c: { type: 'string' } },
              },
              defaults: {},
            },
          },
          {
            targetFormat: 'step',
            kernelId: 'replicad',
            sourceFormat: 'step',
            fidelity: 'brep',
            exportOptions: {
              schema: { type: 'object', properties: { assemblyMode: { type: 'string' } } },
              defaults: { assemblyMode: 'single' },
            },
          },
        ],
      });

      render(<ChatConverter isExpanded />);

      selectFormat('step');
      openExportOptions();

      expect(await screen.findByTestId('rjsf-form')).toBeDefined();
    });

    it('should never show OpenSCAD tessellation options for replicad files', async () => {
      mockActiveKernelId = 'replicad';
      mockCapabilities = createCapabilities({
        routes: [
          {
            targetFormat: 'stl',
            kernelId: 'openrscad',
            sourceFormat: 'stl',
            fidelity: 'mesh',
            exportOptions: {
              schema: {
                type: 'object',
                properties: {
                  segments: { type: 'number', default: 32 },
                  minimumAngle: { type: 'number', default: 12 },
                  minimumSize: { type: 'number', default: 2 },
                },
              },
              defaults: { segments: 32, minimumAngle: 12, minimumSize: 2 },
            },
          },
          {
            targetFormat: 'stl',
            kernelId: 'replicad',
            sourceFormat: 'stl',
            fidelity: 'mesh',
            exportOptions: {
              schema: {
                type: 'object',
                properties: {
                  binary: { type: 'boolean', default: true },
                  tessellation: { type: 'object', properties: { linearTolerance: { type: 'number' } } },
                },
              },
              defaults: { binary: true, tessellation: { linearTolerance: 0.1 } },
            },
          },
        ],
      });

      render(<ChatConverter isExpanded />);

      selectFormat('stl');
      openExportOptions();

      expect(await screen.findByTestId('rjsf-form')).toBeDefined();
    });
  });

  describe('preference persistence', () => {
    it('should restore persisted format selection on mount', async () => {
      const stored = JSON.stringify({ selectedFormats: ['stl'] });
      storePreferences(new TextEncoder().encode(stored));

      render(<ChatConverter isExpanded />);

      await vi.waitFor(() => {
        expect(screen.getByRole('button', { name: /export stl/i })).toBeDefined();
      });
    });

    it('should restore persisted download and save toggles on mount', async () => {
      const stored = JSON.stringify({
        selectedFormats: ['glb'],
        shouldDownload: false,
        shouldSaveToProject: true,
      });
      storePreferences(new TextEncoder().encode(stored));

      render(<ChatConverter isExpanded />);

      await vi.waitFor(() => {
        const saveCheckbox = screen.getByLabelText('Save to project');
        expect((saveCheckbox as HTMLInputElement).dataset['state']).toBe('checked');
      });
    });

    it('should restore a persisted batch image branch without reviving a single-view camera', async () => {
      mockCapabilities = createCapabilities({
        routes: [
          {
            ...imageRoute(),
            content: {
              schema: {
                type: 'object',
                properties: { includeEdges: { type: 'boolean' } },
                additionalProperties: false,
              },
              defaults: { includeEdges: false },
            },
          },
        ],
      });
      storePreferences(
        new TextEncoder().encode(
          JSON.stringify({
            selectedFormats: ['webp'],
            formatOptions: {
              webp: {
                mode: 'batch',
                width: 768,
                height: 576,
                lineWidth: 1,
                axes: true,
                scaleBar: true,
                views: [
                  {
                    id: 'front',
                    label: 'Front',
                    camera: {
                      framing: 'fit',
                      direction: [0, -1, 0],
                      up: [0, 0, 1],
                      projection: { kind: 'orthographic' },
                    },
                  },
                ],
                camera: { framing: 'fit' },
              },
            },
            formatContent: { webp: { includeEdges: true } },
          }),
        ),
      );

      render(<ChatConverter isExpanded />);
      await vi.waitFor(() => {
        expect(screen.getByRole('button', { name: /export webp/i })).toBeDefined();
      });

      openExportOptions();
      await waitFor(() => {
        expect(screen.getAllByTestId('rjsf-form')).toHaveLength(2);
      });
      const exportForm = screen.getAllByTestId('rjsf-form').find((form) => form.dataset['fields']?.startsWith('mode,'));
      expect(exportForm?.dataset['fields']).toBe('mode,width,height,quality,lineWidth,background,axes,scaleBar,views');
      fireEvent.click(screen.getByRole('button', { name: /export webp/i }));
      await vi.waitFor(() => {
        expect(mockDocumentFixture.document.export).toHaveBeenCalledWith('webp', {
          content: { includeEdges: true },
          options: {
            mode: 'batch',
            width: 768,
            height: 576,
            lineWidth: 1,
            axes: true,
            scaleBar: true,
            views: [
              {
                id: 'front',
                label: 'Front',
                camera: {
                  framing: 'fit',
                  direction: [0, -1, 0],
                  up: [0, 0, 1],
                  projection: { kind: 'orthographic' },
                },
              },
            ],
          },
        });
      });
    });

    it('should remove invalid and unknown persisted route options', async () => {
      storePreferences(
        new TextEncoder().encode(
          JSON.stringify({
            selectedFormats: ['stl'],
            formatOptions: { stl: { binary: null, unknown: true } },
          }),
        ),
      );

      render(<ChatConverter isExpanded />);

      await vi.waitFor(() => {
        expect(mockWriteFiles).toHaveBeenCalled();
      });
      const latest = mockWriteFiles.mock.calls.at(-1)?.[0] as Record<string, { content: Uint8Array<ArrayBuffer> }>;
      const written = JSON.parse(new TextDecoder().decode(latest['.tau/export/preferences.json']!.content)) as {
        formatOptions: Record<string, Record<string, unknown>>;
      };
      expect(written.formatOptions['stl']).toEqual({});
    });

    it('should remove persisted options and content when the active kernel has no matching route', async () => {
      storePreferences(
        new TextEncoder().encode(
          JSON.stringify({
            formatOptions: { webp: { width: 1920 } },
            formatContent: { webp: { includeEdges: true } },
          }),
        ),
      );

      render(<ChatConverter isExpanded />);

      await vi.waitFor(() => {
        expect(mockWriteFiles).toHaveBeenCalled();
      });
      const latest = mockWriteFiles.mock.calls.at(-1)?.[0] as Record<string, { content: Uint8Array<ArrayBuffer> }>;
      const written = JSON.parse(new TextDecoder().decode(latest['.tau/export/preferences.json']!.content)) as {
        formatOptions: Record<string, Record<string, unknown>>;
        formatContent: Record<string, Record<string, unknown>>;
      };
      expect(written.formatOptions).not.toHaveProperty('webp');
      expect(written.formatContent).not.toHaveProperty('webp');
    });

    it('should remove persisted content when the route does not advertise content support', async () => {
      storePreferences(
        new TextEncoder().encode(
          JSON.stringify({
            formatContent: { glb: { includeEdges: true } },
          }),
        ),
      );

      render(<ChatConverter isExpanded />);

      await vi.waitFor(() => {
        expect(mockWriteFiles).toHaveBeenCalled();
      });
      const latest = mockWriteFiles.mock.calls.at(-1)?.[0] as Record<string, { content: Uint8Array<ArrayBuffer> }>;
      const written = JSON.parse(new TextDecoder().decode(latest['.tau/export/preferences.json']!.content)) as {
        formatContent: Record<string, Record<string, unknown>>;
      };
      expect(written.formatContent).not.toHaveProperty('glb');
    });

    it('should persist format selection when toggling a format', async () => {
      vi.useFakeTimers();
      try {
        render(<ChatConverter isExpanded />);

        selectFormat('glb');

        await vi.advanceTimersByTimeAsync(150);

        expect(mockWriteFiles).toHaveBeenCalledTimes(1);
        const callArgs = mockWriteFiles.mock.calls[0]![0] as Record<string, { content: Uint8Array<ArrayBuffer> }>;
        const written = JSON.parse(new TextDecoder().decode(callArgs['.tau/export/preferences.json']!.content)) as {
          selectedFormats: string[];
        };
        expect(written.selectedFormats).toEqual(['glb']);
      } finally {
        vi.useRealTimers();
      }
    });

    it('should not attempt to load preferences when contentService is unavailable', () => {
      mockContentService = undefined;
      render(<ChatConverter isExpanded />);

      expect(mockReadFile).not.toHaveBeenCalled();
    });

    it('should load preferences once contentService becomes available', async () => {
      const stored = JSON.stringify({ selectedFormats: ['step'] });
      storePreferences(new TextEncoder().encode(stored));
      mockContentService = undefined;

      const { rerender } = render(<ChatConverter isExpanded />);
      expect(mockReadFile).not.toHaveBeenCalled();

      mockContentService = contentServiceStub();
      rerender(<ChatConverter isExpanded className='force-rerender' />);

      await vi.waitFor(() => {
        expect(mockReadFile).toHaveBeenCalledTimes(1);
      });
    });
  });
});

describe('stored export preferences', () => {
  const preferences = {
    formatContent: {
      glb: { includeTopology: true },
      pnp: { includeEdges: true },
    },
    formatOptions: { stl: { binary: false }, bom: { grouped: true } },
    selectedFormats: ['stl', 'bom', 'pnp'],
    shouldDownload: false,
    shouldSaveToProject: true,
    zipMultiple: true,
  };

  it('should round-trip export-ID choices beside the extension ones', () => {
    const stored = storedExportPreferences(preferences);

    expect(stored).toEqual({
      formatContent: { glb: { includeTopology: true } },
      formatOptions: { stl: { binary: false } },
      selectedFormats: ['stl'],
      exportContent: { pnp: { includeEdges: true } },
      exportOptions: { bom: { grouped: true } },
      selectedExports: ['bom', 'pnp'],
      shouldDownload: false,
      shouldSaveToProject: true,
      zipMultiple: true,
    });
    expect(readStoredExportPreferences(structuredClone(stored))).toEqual(preferences);
  });

  it('should write a file the previous client, which admits catalogue extensions only, still reads', () => {
    const fileExtensions = ['glb', 'stl', 'csv', 'step'] as const;
    const previousClient = z.object({
      formatContent: z.partialRecord(z.enum(fileExtensions), z.record(z.string(), z.boolean())).optional(),
      formatOptions: z.partialRecord(z.enum(fileExtensions), z.record(z.string(), z.unknown())).optional(),
      selectedFormats: z.array(z.enum(fileExtensions)).optional(),
      shouldDownload: z.boolean().optional(),
      shouldSaveToProject: z.boolean().optional(),
      zipMultiple: z.boolean().optional(),
    });

    expect(previousClient.safeParse(preferences).success).toBe(false);
    expect(previousClient.parse(storedExportPreferences(preferences))).toEqual({
      formatContent: { glb: { includeTopology: true } },
      formatOptions: { stl: { binary: false } },
      selectedFormats: ['stl'],
      shouldDownload: false,
      shouldSaveToProject: true,
      zipMultiple: true,
    });
  });

  it('should read a file the previous client wrote', () => {
    expect(
      readStoredExportPreferences({
        selectedFormats: ['step'],
        formatOptions: { stl: { binary: true } },
      }),
    ).toEqual({
      formatContent: {},
      formatOptions: { stl: { binary: true } },
      selectedFormats: ['step'],
      shouldDownload: true,
      shouldSaveToProject: false,
      zipMultiple: false,
    });
  });
});
