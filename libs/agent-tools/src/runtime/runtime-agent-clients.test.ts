import { describe, expect, it, vi } from 'vitest';
import type { CheckedFileWriteResult } from '@taucad/types';

import {
  createRuntimeAgentClients,
  createRuntimeParameterAgentClient,
  fieldCostRefusalCode,
  fieldPictureDeadline,
  withFieldPictureDeadline,
} from '#runtime/runtime-agent-clients.js';
import { buildImageWarmup } from '#runtime/card-look.js';
import type { RuntimeAgentClient, RuntimeAgentImageExporter } from '#runtime/runtime-agent-clients.js';
import { glbChunks } from '#runtime/glb-chunks.js';
import { planetaryGlb } from '#runtime/planetary-glb.fixture.js';
import type { CaptureWorkbenchView } from '@taucad/chat/rpc';
import { parameterRequestIdSchema } from '@taucad/project-core/parameter-request-id';
import type {
  Description,
  Evaluation,
  ExportFile,
  ExportResult,
  Rendering,
  RuntimeDocument,
  UpdateOutcome,
  ViewSubscription,
  ViewUpdateOutcome,
  WideViewRequest,
} from '@taucad/runtime';
import type {
  ExportRoute,
  KernelIssue,
  RuntimeCapabilities,
  RuntimeContentKey,
  TessellationReport,
} from '@taucad/runtime/types';
import { createActor, createAsyncLogic, waitFor } from 'xstate';
import { parameterSetMachine } from '@taucad/parameters/set-machine';
import type { ParameterSetActors, ParameterSetLoadInput } from '@taucad/parameters/set-machine';
import { admitParameterManifest, compileParameterManifest, resolveParameterSnapshot } from '@taucad/parameters';
import type { ParameterSnapshot } from '@taucad/parameters';
import { runtimeDocumentIdSchema, runtimeEvaluationIdSchema, runtimeRequestIdSchema } from '@taucad/runtime/types';

const glb = (): Uint8Array<ArrayBuffer> => {
  const bytes = new Uint8Array(12);
  const header = new DataView(bytes.buffer);
  header.setUint32(0, 0x46_54_6c_67, true);
  header.setUint32(4, 2, true);
  header.setUint32(8, bytes.byteLength, true);
  return bytes;
};

const evaluation = (views = [{ id: 'model', title: 'Model', mimeType: 'model/gltf-binary' }]): Evaluation => ({
  success: true,
  id: runtimeEvaluationIdSchema.parse('evaluation-1'),
  transient: false,
  views,
  exports: [],
  issues: [],
});
const rendering = (
  artifact: Extract<Rendering, { success: true }>['artifact'],
  view = 'model',
  hash = 'render-1',
): Rendering => ({
  success: true,
  requestId: runtimeRequestIdSchema.parse('render-1'),
  evaluationId: runtimeEvaluationIdSchema.parse('evaluation-1'),
  transient: false,
  view,
  artifact,
  hash,
  issues: [],
});
/** A minimal version 0 field envelope: a sphere with no slots (hashes are checked for shape only). */
const fieldEnvelope = JSON.stringify({
  version: 0,
  requires: [],
  module: {
    code: 'fn m_field(p: vec3f) -> f32 { return length(p) - 10.0; }',
    entries: { field: 'm_field' },
    hash: 'sha256:23c64f286c83e135ae7b3045d6dbcf7840f9fa5bb0e61030039fb0e7f3b52d51',
  },
  uniforms: {
    members: [],
    byteLength: 0,
    values: {},
    hash: 'sha256:44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a',
  },
  frame: { length: 'mm', up: '+z' },
  bounds: { min: [-10, -10, -10], max: [10, 10, 10], quality: 'proven' },
  distance: { quality: 'bound', stepScale: 1 },
  parts: [{ id: 'part', name: 'Part' }],
});
const defaultExport: ExportResult = {
  success: true,
  exportId: 'mesh',
  evaluationId: runtimeEvaluationIdSchema.parse('evaluation-1'),
  files: [{ name: 'model.stl', mimeType: 'model/stl', bytes: Uint8Array.of(1) }],
  issues: [],
};
/** The runtime's refusal of a content key the selected route lacks. */
const contentRefusal = (key: string): ExportResult => ({
  success: false,
  issues: [
    {
      code: 'RUNTIME_CONTENT_UNSUPPORTED',
      message: `Content property "${key}" is not supported by this route.`,
      type: 'runtime',
      severity: 'error',
    },
  ],
});

type ExportRequest = Parameters<RuntimeDocument['export']>[1];
type RuntimeFixtureOptions = Readonly<{
  evaluate?: (path: string) => Promise<Evaluation> | Evaluation;
  render?: (path: string, view: string | undefined) => Promise<Rendering> | Rendering;
  export?: (path: string, to: string, request: ExportRequest) => Promise<ExportResult> | ExportResult;
  kernelId?: string;
  capabilities?: RuntimeAgentClient['capabilities'];
}>;

const runtimeFixture = (options: RuntimeFixtureOptions = {}) => {
  const documents: RuntimeDocument[] = [];
  const viewRequests: Array<Readonly<{ path: string; id: string | undefined; request: WideViewRequest }>> = [];
  const documentFor = (path: string): RuntimeDocument => {
    const view = (id?: string, request: WideViewRequest = {}): ViewSubscription => {
      viewRequests.push({ path, id, request });
      return viewSubscription(id, request);
    };
    const viewSubscription = (id: string | undefined, request: WideViewRequest): ViewSubscription => ({
      view: id,
      request,
      on: () => () => undefined,
      rendering: vi.fn(
        async (): Promise<ViewUpdateOutcome> => ({
          superseded: false,
          rendering: await (options.render?.(path, id) ??
            rendering({ mimeType: 'model/gltf-binary', content: glb() }, id)),
        }),
      ),
      update: vi.fn(
        async (): Promise<ViewUpdateOutcome> => ({
          superseded: false,
          rendering: await (options.render?.(path, id) ??
            rendering({ mimeType: 'model/gltf-binary', content: glb() }, id)),
        }),
      ),
      close: vi.fn(),
    });
    function documentView(): ViewSubscription<string, Readonly<{ options?: never; instance?: never; content?: never }>>;
    function documentView<Id extends string>(id: Id, request?: WideViewRequest): ViewSubscription<Id>;
    function documentView(id?: string, request?: WideViewRequest): ViewSubscription {
      return view(id, request);
    }
    const document: RuntimeDocument = {
      id: runtimeDocumentIdSchema.parse(`document:${path}`),
      view: documentView,
      export: vi.fn(
        async (to: string, request?: ExportRequest) => options.export?.(path, to, request) ?? defaultExport,
      ),
      evaluation: vi.fn(
        async (): Promise<UpdateOutcome> => ({
          superseded: false,
          evaluation: await (options.evaluate?.(path) ?? evaluation()),
        }),
      ),
      update: vi.fn(
        async (): Promise<UpdateOutcome> => ({
          superseded: false,
          evaluation: await (options.evaluate?.(path) ?? evaluation()),
        }),
      ),
      on: () => () => undefined,
      close: vi.fn(),
    };
    documents.push(document);
    return document;
  };
  const open = vi.fn<RuntimeAgentClient['open']>((input) => {
    if (!('path' in input.source) || input.source.path === undefined) {
      throw new TypeError('Agent fixture requires a filesystem source');
    }
    return documentFor(input.source.path);
  });
  const runtime: RuntimeAgentClient = {
    open,
    describe: vi.fn(async (): Promise<Description> => ({ success: false, kernelId: options.kernelId, issues: [] })),
    capabilities: options.capabilities,
  };
  return { runtime, open, documents, viewRequests };
};

const clientsFor = (
  fixture: ReturnType<typeof runtimeFixture>,
  exportImage: RuntimeAgentImageExporter = async () => [
    { name: 'render.webp', mimeType: 'image/webp', bytes: Uint8Array.of(1) },
  ],
) => {
  const exporter = vi.fn<RuntimeAgentImageExporter>(exportImage);
  const clients = createRuntimeAgentClients({
    runtime: fixture.runtime,
    exportImage: exporter,
    mapRuntimeError: (error) => ({ success: false, errorCode: 'UNKNOWN', message: String(error) }),
  });
  /* A 3D capture sends two jobs, the capture and its card pictures; these are the captures, in order. */
  const captureJobs = () => exporter.mock.calls.map(([job]) => job).filter((job) => job.kind === 'capture');
  const cardJobs = () => exporter.mock.calls.map(([job]) => job).filter((job) => job.kind === 'card');
  return { ...clients, ...fixture, exporter, captureJobs, cardJobs };
};

describe('createRuntimeAgentClients', () => {
  it('preserves authentication issues through evaluation, export and capture', async () => {
    const issue = {
      code: 'AUTHENTICATION_ERROR',
      message: 'Authentication timeout',
      type: 'connection',
      severity: 'error',
    } as const;
    const fixture = runtimeFixture({
      evaluate: () => ({
        success: false,
        id: runtimeEvaluationIdSchema.parse('failed'),
        transient: false,
        issues: [issue],
      }),
      export: () => ({ success: false, issues: [issue] }),
    });
    const clients = clientsFor(fixture);
    await expect(clients.kernelClient.evaluateModel({ targetFile: 'main.kcl' })).resolves.toMatchObject({
      success: true,
      status: 'error',
      kernelIssues: [issue],
    });
    await expect(clients.graphics.exportModel({ targetFile: 'main.kcl', to: 'stl' })).resolves.toMatchObject({
      success: false,
      errorCode: 'AUTHENTICATION_ERROR',
      message: 'Authentication timeout',
    });
    await expect(
      clients.images.captureImages({ targetFile: 'main.kcl', angles: ['isometric'] }),
    ).resolves.toMatchObject({
      success: false,
      errorCode: 'AUTHENTICATION_ERROR',
      message: 'Authentication timeout',
    });
    expect(fixture.documents).toHaveLength(3);
    for (const document of fixture.documents) {
      expect(document.close).toHaveBeenCalledOnce();
    }
  });

  it('reports the default view mesh cost the kernel delivered', async () => {
    const tessellation = {
      triangles: 1308,
      vertices: 656,
      elapsed: 42,
      voxelSize: 0.5,
      activeVoxels: 2846,
      memoryBytes: 1_296_848,
    };
    const clients = clientsFor(
      runtimeFixture({ render: () => rendering({ mimeType: 'model/gltf-binary', content: glb(), tessellation }) }),
    );

    await expect(clients.kernelClient.evaluateModel({ targetFile: 'main.ts' })).resolves.toMatchObject({
      success: true,
      status: 'ready',
      tessellation,
    });
  });

  it('should report an open solid as an error though its default view rendered', async () => {
    const openSolid = {
      code: 'GEOMETRY_INVALID',
      severity: 'error',
      type: 'kernel',
      message: "Part 'Cube' is not a closed solid.",
    } as const;
    const clients = clientsFor(runtimeFixture({ evaluate: () => ({ ...evaluation(), issues: [openSolid] }) }));

    await expect(clients.kernelClient.evaluateModel({ targetFile: 'main.ts' })).resolves.toMatchObject({
      success: true,
      status: 'error',
      kernelIssues: [openSolid],
      views: ['model'],
    });
  });

  it('should report the effective tessellation resolution the kernel delivered (I7)', async () => {
    const tessellation: TessellationReport = {
      triangles: 1_999_872,
      vertices: 1_000_014,
      elapsed: 812,
      requested: 'extra-high',
      linearTolerance: 0.02,
      angularTolerance: 10,
    };
    const clients = clientsFor(
      runtimeFixture({ render: () => rendering({ mimeType: 'model/gltf-binary', content: glb(), tessellation }) }),
    );

    await expect(clients.kernelClient.evaluateModel({ targetFile: 'main.ts' })).resolves.toMatchObject({
      success: true,
      status: 'ready',
      tessellation,
    });
  });

  it('should report what the build reused and cost, and the meshes the kernel kept (R18)', async () => {
    const build = {
      reused: false,
      elapsed: 7735,
      operations: { reused: 412, computed: 108 },
      costliest: [{ operation: 'Shape.fillet', elapsed: 2100, calls: 12 }],
    };
    const tessellation: TessellationReport = {
      triangles: 12,
      vertices: 8,
      elapsed: 3,
      meshes: { reused: 1, computed: 1 },
    };
    const clients = clientsFor(
      runtimeFixture({
        evaluate: () => ({ ...evaluation(), build }),
        render: () => rendering({ mimeType: 'model/gltf-binary', content: glb(), tessellation }),
      }),
    );

    await expect(clients.kernelClient.evaluateModel({ targetFile: 'main.ts' })).resolves.toMatchObject({
      success: true,
      status: 'ready',
      build,
      tessellation,
    });
  });

  it('omits the build report from a runtime that reports none', async () => {
    const clients = clientsFor(runtimeFixture());

    expect(await clients.kernelClient.evaluateModel({ targetFile: 'main.ts' })).not.toHaveProperty('build');
  });

  it('omits the mesh cost when the kernel reports none', async () => {
    const clients = clientsFor(runtimeFixture());

    const result = await clients.kernelClient.evaluateModel({ targetFile: 'main.ts' });
    expect(result).not.toHaveProperty('tessellation');
  });

  it('should summarize the default view mesh against the admission limits the host supplies', async () => {
    const text = JSON.stringify({
      nodes: [{ mesh: 0 }],
      // eslint-disable-next-line @typescript-eslint/naming-convention -- glTF attribute semantics are uppercase by specification.
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      accessors: [{ componentType: 5126, type: 'VEC3', count: 3, min: [0, 0, 0], max: [0.02, 0.01, 0.03] }],
    });
    const json = new TextEncoder().encode(text.padEnd(Math.ceil(text.length / 4) * 4, ' '));
    const content = new Uint8Array(20 + json.byteLength);
    const header = new DataView(content.buffer);
    header.setUint32(0, 0x46_54_6c_67, true);
    header.setUint32(4, 2, true);
    header.setUint32(8, content.byteLength, true);
    header.setUint32(12, json.byteLength, true);
    header.setUint32(16, 0x4e_4f_53_4a, true);
    content.set(json, 20);
    const admissionLimits = vi.fn(async () => ({ maxTriangles: 4, maxVertices: 2, maxSubjectBytes: 64 }));
    const fixture = runtimeFixture({ render: () => rendering({ mimeType: 'model/gltf-binary', content }) });
    const clients = createRuntimeAgentClients({
      runtime: fixture.runtime,
      exportImage: async () => undefined,
      mapRuntimeError: (error) => ({ success: false, errorCode: 'UNKNOWN', message: String(error) }),
      admissionLimits,
    });

    const result = await clients.kernelClient.evaluateModel({ targetFile: 'main.ts' });
    if (!result.success) {
      expect.fail(result.message);
    }

    expect(result.status).toBe('ready');
    expect(result.summary).toEqual({
      bounds: { min: { x: 0, y: -30, z: 0 }, max: { x: 20, y: 0, z: 10 }, size: { x: 20, y: 30, z: 10 }, unit: 'mm' },
      componentCount: 1,
      triangles: 1,
      vertices: 3,
      admission: {
        triangles: { estimated: 1, limit: 4 },
        vertices: { estimated: 3, limit: 2 },
        subjectBytes: { estimated: 72, limit: 64 },
        warning: expect.stringContaining(
          "the engine's admission limits (subject bytes about 72, limit 64; vertices about 3, limit 2).",
        ) as string,
      },
    });
    expect(admissionLimits).toHaveBeenCalledOnce();

    const headerOnly = await clientsFor(runtimeFixture()).kernelClient.evaluateModel({ targetFile: 'main.ts' });
    expect(headerOnly).not.toHaveProperty('summary');
  });

  it('should report a mechanism the default view rendering dropped, from its diagnostics', async () => {
    const issue: KernelIssue = {
      code: 'INVALID_REFERENCE',
      severity: 'warning',
      type: 'kernel',
      message: 'Mechanism /couplings/0/joint: Coupling names unknown joint "ring". Name a declared joint.',
      details: {
        producer: { kernelId: 'replicad' },
        mechanism: {
          code: 'UNKNOWN_JOINT',
          path: '/couplings/0/joint',
          message: 'Coupling names unknown joint "ring".',
          recovery: 'Name a declared joint.',
        },
      },
    };
    const fixture = runtimeFixture({
      render: () => ({ ...rendering({ mimeType: 'model/gltf-binary', content: glb() }), issues: [issue] }),
    });

    const result = await clientsFor(fixture).kernelClient.evaluateModel({ targetFile: 'main.ts' });
    if (!result.success) {
      expect.fail(result.message);
    }

    expect(result.kernelIssues).toEqual([issue]);
    expect(result.mechanism).toEqual({
      declared: true,
      admitted: false,
      links: 0,
      joints: 0,
      couplings: 0,
      animations: [],
      issues: [{ code: 'UNKNOWN_JOINT', path: '/couplings/0/joint' }],
    });
    expect(await clientsFor(runtimeFixture()).kernelClient.evaluateModel({ targetFile: 'main.ts' })).not.toHaveProperty(
      'mechanism',
    );
  });

  it('should open every request-scoped document unwatched', async () => {
    const fixture = runtimeFixture();
    const clients = clientsFor(fixture);

    await clients.kernelClient.evaluateModel({ targetFile: 'main.ts' });
    await clients.graphics.exportModel({ targetFile: 'main.ts', to: 'stl' });
    await clients.images.captureImages({ targetFile: 'main.ts', angles: ['isometric'] });

    expect(fixture.open).toHaveBeenCalledTimes(3);
    for (const [input] of fixture.open.mock.calls) {
      expect(input.watch).toBe(false);
    }
  });

  it('keeps concurrent captures and exports scoped to their source documents', async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const order: string[] = [];
    const fixture = runtimeFixture({
      render: async (path, view) => {
        order.push(path);
        if (path === 'a.ts') {
          entered.resolve();
          await release.promise;
        }
        return rendering({ mimeType: 'model/gltf-binary', content: glb() }, view, path);
      },
      export: (path, to) => ({
        success: true,
        exportId: to,
        evaluationId: runtimeEvaluationIdSchema.parse('evaluation-1'),
        issues: [],
        files: [
          { name: `${path}.${to}`, mimeType: to === 'stl' ? 'model/stl' : 'image/svg+xml', bytes: Uint8Array.of(1) },
        ],
      }),
    });
    const clients = clientsFor(fixture);
    const blocked = clients.images.captureImages({ targetFile: 'a.ts', angles: ['isometric'] });
    const sibling = clients.images.captureImages({ targetFile: 'b.ts', angles: ['isometric'] });
    await entered.promise;
    const [mesh, drawing] = await Promise.all([
      clients.graphics.exportModel({ targetFile: 'mesh.ts', to: 'stl' }),
      clients.graphics.exportModel({ targetFile: 'drawing.ts', to: 'svg' }),
    ]);
    expect(mesh).toMatchObject({ success: true, files: [{ name: 'mesh.ts.stl' }] });
    expect(drawing).toMatchObject({ success: true, files: [{ name: 'drawing.ts.svg' }] });
    await expect(sibling).resolves.toMatchObject({ success: true, images: [{ view: 'model', angle: 'isometric' }] });
    release.resolve();
    await expect(blocked).resolves.toMatchObject({ success: true, images: [{ view: 'model', angle: 'isometric' }] });
    expect(order).toEqual(['a.ts', 'b.ts']);
    expect(clients.captureJobs().map((job) => job.sourcePath)).toEqual(['b.ts', 'a.ts']);
    for (const document of fixture.documents) {
      expect(document.close).toHaveBeenCalledOnce();
    }
  });

  it('propagates cancellation and does not start image execution after abort', async () => {
    const controller = new AbortController();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const fixture = runtimeFixture({
      render: async (_path, view) => {
        entered.resolve();
        await release.promise;
        return rendering({ mimeType: 'model/gltf-binary', content: glb() }, view);
      },
    });
    const clients = clientsFor(fixture);
    const pending = clients.images.captureImages(
      { targetFile: 'cancel.ts', angles: ['isometric'] },
      { signal: controller.signal },
    );
    await entered.promise;
    controller.abort(new Error('stop capture'));
    release.resolve();
    await expect(pending).resolves.toMatchObject({ success: false, message: 'Error: stop capture' });
    expect(clients.exporter).not.toHaveBeenCalled();
    expect(fixture.documents[0]?.close).toHaveBeenCalledOnce();
  });

  it('uses a declared SVG view, keeps annotations, and permits unitless drawing capture', async () => {
    const exporter = vi.fn<RuntimeAgentImageExporter>(async () => [
      { name: 'drawing.png', mimeType: 'image/png', bytes: Uint8Array.of(1) },
    ]);
    const fixture = runtimeFixture({
      evaluate: () => evaluation([{ id: 'drawing', title: 'Drawing', mimeType: 'image/svg+xml' }]),
      render: (_path, view) =>
        rendering(
          {
            mimeType: 'image/svg+xml',
            content: '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
            units: { length: 'cm' },
          },
          view,
          'svg-hash',
        ),
    });
    const clients = clientsFor(fixture, exporter);
    await expect(
      clients.images.captureImages({ targetFile: 'drawing.ts', angles: ['isometric'], view: 'drawing' }),
    ).resolves.toMatchObject({
      success: true,
      images: [{ view: 'drawing' }],
    });
    expect(clients.exporter.mock.calls[0]?.[0]).toMatchObject({
      sourceFormat: 'svg',
      exportOptions: { axes: false, scaleBar: true, lengthSymbol: 'cm' },
    });
    await expect(
      clients.images.captureImages({
        targetFile: 'drawing.ts',
        angles: ['front', 'back', 'right', 'left', 'top', 'bottom'],
        view: 'drawing',
      }),
    ).resolves.toEqual({
      success: true,
      images: [{ view: 'drawing', dataUrl: 'data:image/png;base64,AQ==' }],
      message:
        'View drawing is a 2D drawing with one canonical view, so angles returned one image; camera angles apply to 3D views only.',
    });
    expect(clients.exporter).toHaveBeenCalledTimes(2);
    const unitless = clientsFor(
      runtimeFixture({
        evaluate: () => evaluation([{ id: 'drawing', title: 'Drawing', mimeType: 'image/svg+xml' }]),
        render: (_path, view) =>
          rendering({ mimeType: 'image/svg+xml', content: '<svg xmlns="http://www.w3.org/2000/svg"></svg>' }, view),
      }),
      exporter,
    );
    await expect(
      unitless.images.captureImages({
        targetFile: 'drawing.ts',
        angles: ['front', 'back', 'right', 'left', 'top', 'bottom'],
      }),
    ).resolves.toEqual({
      success: true,
      images: [{ view: 'drawing', dataUrl: 'data:image/png;base64,AQ==' }],
      message:
        'View drawing is a 2D drawing with one canonical view, so angles returned one image; camera angles apply to 3D views only.',
    });
    expect(unitless.exporter.mock.calls[2]?.[0]).toMatchObject({
      exportOptions: { axes: false, scaleBar: false },
    });
    expect(unitless.exporter.mock.calls[2]?.[0].exportOptions).not.toHaveProperty('lengthSymbol');
  });

  it('rejects malformed or unknown display artifacts before image execution', async () => {
    for (const artifact of [
      { mimeType: 'model/gltf-binary', content: new TextEncoder().encode('{}') },
      { mimeType: 'application/x-webrtc', content: Uint8Array.of(1) },
    ] as const) {
      const clients = clientsFor(runtimeFixture({ render: (_path, view) => rendering(artifact, view) }));
      // oxlint-disable-next-line eslint/no-await-in-loop -- each artifact has an isolated document and exporter.
      await expect(
        clients.images.captureImages({ targetFile: 'bad.ts', angles: ['isometric'] }),
      ).resolves.toMatchObject({
        success: false,
      });
      expect(clients.exporter).not.toHaveBeenCalled();
    }
  });

  it('refuses to capture a BRep table as it did before the kind was admitted, and captures its mesh view by default', async () => {
    const brepView = { id: 'brep', title: 'BRep', mimeType: 'model/vnd.tau.brep-table' };
    const modelView = { id: 'model', title: 'Model', mimeType: 'model/gltf-binary' };
    const render = (_path: string, view: string | undefined) =>
      view === 'brep'
        ? rendering(
            {
              mimeType: 'model/vnd.tau.brep-table',
              content: Uint8Array.of(0x54, 0x46, 0x54, 0x31, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0),
            },
            view,
          )
        : rendering({ mimeType: 'model/gltf-binary', content: glb() }, view, 'mesh-hash');
    const clients = clientsFor(runtimeFixture({ evaluate: () => evaluation([modelView, brepView]), render }));
    await expect(
      clients.images.captureImages({ targetFile: 'part.ts', view: 'brep', angles: ['isometric'] }),
    ).resolves.toEqual({
      success: false,
      errorCode: expect.any(String) as unknown,
      message: 'Cannot capture model/vnd.tau.brep-table',
    });
    expect(clients.exporter).not.toHaveBeenCalled();
    await expect(clients.images.captureImages({ targetFile: 'part.ts', angles: ['isometric'] })).resolves.toMatchObject(
      { success: true, images: [{ view: 'model' }] },
    );
  });

  it('takes the runtime default, never a BRep table, for options and lists it first', async () => {
    const brepView = { id: 'brep', title: 'BRep', mimeType: 'model/vnd.tau.brep-table' };
    const drawingView = { id: 'drawing', title: 'Drawing', mimeType: 'image/svg+xml' };
    const clients = clientsFor(
      runtimeFixture({
        evaluate: () => evaluation([brepView, drawingView]),
        render: (_path, view) => rendering({ mimeType: 'image/svg+xml', content: '<svg></svg>' }, view),
      }),
    );
    const options = { scale: 2 };
    const result = await clients.kernelClient.evaluateModel({ targetFile: 'part.ts', options });
    expect(result).toMatchObject({ success: true, views: ['drawing', 'brep'] });
    expect(clients.viewRequests.at(-1)).toMatchObject({ id: 'drawing', request: { options } });
  });

  it('draws a field through the field edges, and its mesh when the field is too costly or a pose is asked', async () => {
    const fieldView = { id: 'field', title: 'Field', mimeType: 'model/vnd.tau.field+json' };
    const modelView = { id: 'model', title: 'Model', mimeType: 'model/gltf-binary' };
    const render = (_path: string, view: string | undefined) =>
      view === 'field'
        ? rendering({ mimeType: 'model/vnd.tau.field+json', content: fieldEnvelope }, view, 'field-hash')
        : rendering({ mimeType: 'model/gltf-binary', content: glb() }, view, 'mesh-hash');

    const both = clientsFor(runtimeFixture({ evaluate: () => evaluation([fieldView, modelView]), render }));
    await expect(both.images.captureImages({ targetFile: 'field.wgsl', angles: ['isometric'] })).resolves.toMatchObject(
      { success: true, images: [{ view: 'field', angle: 'isometric' }] },
    );
    expect(both.viewRequests.map(({ id }) => id)).toEqual(['field']);
    expect(both.captureJobs()).toEqual([
      expect.objectContaining({
        sourceFormat: 'field',
        content: fieldEnvelope,
        geometryHash: 'field-hash',
        format: 'webp',
        exportOptions: expect.objectContaining({ route: 'auto', lines: false }) as unknown,
      }),
    ]);
    // A field has no time option in an agent capture: every agent still draws the field's default clock.
    expect(both.captureJobs()[0]?.exportOptions).not.toHaveProperty('time');

    /* The image service estimates the field too costly to march: the capture comes from the meshed model view. */
    const costly = clientsFor(
      runtimeFixture({ evaluate: () => evaluation([fieldView, modelView]), render }),
      async (job) => {
        if (job.sourceFormat === 'field') {
          throw Object.assign(new Error('estimated 45 s'), { code: fieldCostRefusalCode });
        }
        return [{ name: 'render.webp', mimeType: 'image/webp', bytes: Uint8Array.of(1) }];
      },
    );
    await expect(
      costly.images.captureImages({ targetFile: 'field.wgsl', angles: ['isometric'] }),
    ).resolves.toMatchObject({ success: true, images: [{ view: 'model' }] });
    expect(costly.viewRequests.map(({ id }) => id)).toEqual(['field', 'model']);
    expect(costly.captureJobs().map((job) => job.sourceFormat)).toEqual(['field', 'glb']);

    /* The section guidance that wraps a refusal keeps it a cost refusal, so a cut still falls back to the mesh. */
    const costlySection = clientsFor(
      runtimeFixture({ evaluate: () => evaluation([fieldView, modelView]), render }),
      async (job) => {
        if (job.sourceFormat === 'field') {
          throw Object.assign(new Error('estimated 45 s'), { code: fieldCostRefusalCode });
        }
        return [{ name: 'render.webp', mimeType: 'image/webp', bytes: Uint8Array.of(1) }];
      },
    );
    await expect(
      costlySection.images.captureImages({
        targetFile: 'field.wgsl',
        angles: ['isometric'],
        section: { plane: 'xy', offset: 0.006 },
      }),
    ).resolves.toMatchObject({ success: true, images: [{ view: 'model' }] });
    expect(costlySection.captureJobs().map((job) => job.sourceFormat)).toEqual(['field', 'glb']);

    /* A pose moves mesh components, so it draws the mesh from the start. */
    const posed = clientsFor(runtimeFixture({ evaluate: () => evaluation([fieldView, modelView]), render }));
    await posed.images.captureImages({
      targetFile: 'field.wgsl',
      angles: ['isometric'],
      pose: { animation: { id: 'spin', time: 0 } },
    });
    expect(posed.viewRequests.map(({ id }) => id)).toEqual(['model']);

    /* A model that offers only the field always marches it: there is no mesh to fall back to. */
    const fieldOnly = clientsFor(runtimeFixture({ evaluate: () => evaluation([fieldView]), render }));
    await expect(
      fieldOnly.images.captureImages({ targetFile: 'field.wgsl', angles: ['isometric'] }),
    ).resolves.toMatchObject({ success: true });
    expect(fieldOnly.captureJobs()[0]).toMatchObject({ sourceFormat: 'field', exportOptions: { route: 'field' } });
  });

  it('stops a field picture past its deadline and kills the renderer that holds it', async () => {
    vi.useFakeTimers();
    try {
      const kill = vi.fn();
      const pending = withFieldPictureDeadline(Promise.withResolvers<never>().promise, kill);
      const outcome = expect(pending).rejects.toMatchObject({ code: 'timeout' });
      await vi.advanceTimersByTimeAsync(fieldPictureDeadline);
      await outcome;
      expect(kill).toHaveBeenCalledOnce();
      await expect(withFieldPictureDeadline(Promise.resolve(7), kill)).resolves.toBe(7);
      expect(kill).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('measures a field through its meshed model view, and a field-only model through nothing', async () => {
    const fieldView = { id: 'field', title: 'Field', mimeType: 'model/vnd.tau.field+json' };
    const meshed = (_path: string, view: string | undefined): Rendering =>
      view === 'model'
        ? rendering({ mimeType: 'model/gltf-binary', content: planetaryGlb() }, view)
        : rendering({ mimeType: 'model/vnd.tau.field+json', content: fieldEnvelope }, view);
    const both = clientsFor(
      runtimeFixture({
        evaluate: () => evaluation([fieldView, { id: 'model', title: 'Model', mimeType: 'model/gltf-binary' }]),
        render: meshed,
      }),
    );
    const result = await both.kernelClient.evaluateModel({ targetFile: 'main.wgsl' });
    if (!result.success) {
      expect.fail(result.message);
    }
    expect(result.status).toBe('ready');
    expect(result.views).toEqual(['field', 'model']);
    expect(result.summary).toMatchObject({ componentCount: expect.any(Number) as number });
    expect(both.viewRequests.map(({ id }) => id)).toEqual(['model']);

    const options = { meshAdaptivity: 0.5 };
    await both.kernelClient.evaluateModel({ targetFile: 'main.wgsl', options });
    expect(both.viewRequests.at(-1)).toMatchObject({ id: 'model', request: { options } });

    const fieldOnly = clientsFor(runtimeFixture({ evaluate: () => evaluation([fieldView]), render: meshed }));
    const unmeasured = await fieldOnly.kernelClient.evaluateModel({ targetFile: 'main.wgsl' });
    expect(unmeasured).not.toHaveProperty('summary');
    expect(fieldOnly.viewRequests.map(({ id }) => id)).toEqual([undefined]);
  });

  it('keeps a valid field ready and warns when its mesh is unavailable', async () => {
    const fieldView = { id: 'field', title: 'Field', mimeType: 'model/vnd.tau.field+json' };
    const noMesh = clientsFor(
      runtimeFixture({
        evaluate: () => evaluation([fieldView, { id: 'model', title: 'Model', mimeType: 'model/gltf-binary' }]),
        render: (_path, view): Rendering =>
          view === 'model'
            ? {
                success: false,
                view,
                requestId: runtimeRequestIdSchema.parse('render-1'),
                evaluationId: runtimeEvaluationIdSchema.parse('evaluation-1'),
                transient: false,
                issues: [{ code: 'GPU_UNAVAILABLE', message: 'No WebGPU or WebGL2.', severity: 'error' }],
              }
            : rendering({ mimeType: 'model/vnd.tau.field+json', content: fieldEnvelope }, view),
      }),
    );
    const result = await noMesh.kernelClient.evaluateModel({ targetFile: 'main.wgsl' });
    if (!result.success) {
      expect.fail(result.message);
    }
    expect(result.status).toBe('ready');
    expect(result).not.toHaveProperty('summary');
    expect(result.kernelIssues).toEqual([expect.objectContaining({ code: 'GPU_UNAVAILABLE', severity: 'warning' })]);
    expect(noMesh.viewRequests.map(({ id }) => id)).toEqual(['model', undefined]);
  });

  it('passes exact GLB bytes and validates the complete ordered multi-angle batch', async () => {
    const bytes = glb();
    const names = ['front', 'back', 'right', 'left', 'top', 'bottom'] as const;
    const fixture = runtimeFixture({
      render: (_path, view) => rendering({ mimeType: 'model/gltf-binary', content: bytes }, view, 'mesh'),
    });
    const clients = clientsFor(fixture, async () =>
      names.map((name) => ({ name: `render-${name}.webp`, mimeType: 'image/webp', bytes: Uint8Array.of(1) })),
    );
    const result = await clients.images.captureImages({
      targetFile: 'mesh.ts',
      angles: ['front', 'back', 'right', 'left', 'top', 'bottom'],
    });
    expect(clients.exporter.mock.calls[0]?.[0]).toMatchObject({
      content: bytes,
      sourceFormat: 'glb',
      geometryHash: 'mesh',
    });
    expect(result).toMatchObject({ success: true, images: names.map((angle) => ({ view: 'model', angle })) });
    for (const files of [
      [] as ExportFile[],
      [{ name: 'wrong.png', mimeType: 'image/png', bytes: Uint8Array.of(1) }],
      [{ name: 'empty.webp', mimeType: 'image/webp', bytes: new Uint8Array() }],
      names.map((name, i) => ({
        name: `render-${i === 0 ? 'back' : name}.webp`,
        mimeType: 'image/webp',
        bytes: Uint8Array.of(1),
      })),
    ]) {
      const invalid = clientsFor(fixture, async () => files);
      // oxlint-disable-next-line eslint/no-await-in-loop -- each table row verifies a distinct invalid batch.
      const outcome = await invalid.images.captureImages({
        targetFile: 'mesh.ts',
        angles: ['front', 'back', 'right', 'left', 'top', 'bottom'],
      });
      expect(outcome.success).toBe(false);
      if (!outcome.success) {
        expect(outcome.message).toContain('Image capture expected');
      }
    }
    for (const [malformed, expectedMessage] of [
      [new Uint8Array(), 'GLB artifact content must be nonempty Uint8Array bytes.'],
      [
        (() => {
          const value = glb();
          new DataView(value.buffer).setUint32(4, 1, true);
          return value;
        })(),
        'not a GLB 2 container',
      ],
      [
        (() => {
          const value = glb();
          new DataView(value.buffer).setUint32(8, 24, true);
          return value;
        })(),
        'not a GLB 2 container',
      ],
    ] as const) {
      const invalid = clientsFor(
        runtimeFixture({
          render: (_path, view) => rendering({ mimeType: 'model/gltf-binary', content: malformed }, view),
        }),
      );
      // oxlint-disable-next-line eslint/no-await-in-loop -- each malformed GLB has an isolated document.
      const outcome = await invalid.images.captureImages({ targetFile: 'mesh.ts', angles: ['isometric'] });
      expect(outcome.success).toBe(false);
      if (!outcome.success) {
        expect(outcome.message).toContain(expectedMessage);
      }
      expect(invalid.exporter).not.toHaveBeenCalled();
    }
  });
});

describe('createRuntimeAgentClients per-call parameters and sections', () => {
  it('passes per-call parameters to every geometry document as caller overrides', async () => {
    const fixture = runtimeFixture();
    const clients = clientsFor(fixture);
    const parameters = { voxelSize: 0.5, part: 'Shade Print' };

    await clients.kernelClient.evaluateModel({ targetFile: 'main.ts', parameters });
    await clients.graphics.exportModel({ targetFile: 'main.ts', to: 'stl', parameters });
    await clients.images.captureImages({ targetFile: 'main.ts', angles: ['isometric'], parameters });
    await clients.kernelClient.evaluateModel({ targetFile: 'main.ts', parameters: {} });

    const inputs = fixture.open.mock.calls.map(([input]) => input);
    expect(inputs.slice(0, 3).map((input) => input.parameters)).toEqual([parameters, parameters, parameters]);
    // An empty object is the stored group alone, exactly like omitting it.
    expect(inputs[3]).not.toHaveProperty('parameters');
  });

  it('cuts a 3D capture with the requested plane, keys its identity and reports what was kept', async () => {
    const fixture = runtimeFixture();
    const clients = clientsFor(fixture);

    const plain = await clients.images.captureImages({ targetFile: 'main.ts', angles: ['isometric'] });
    const cut = await clients.images.captureImages({
      targetFile: 'main.ts',
      angles: ['isometric'],
      section: { plane: 'xy', offset: 0.006 },
    });

    expect(plain).not.toHaveProperty('message');
    expect(cut).toMatchObject({ success: true, message: 'Section xy: kept z ≤ 0.006 m; the cut face is capped.' });
    const [plainJob, cutJob] = clients.captureJobs();
    /* The card picture shows the same cut as the capture. */
    expect(clients.cardJobs()[1]?.exportOptions).toMatchObject({
      sections: { planes: [{ point: [0, 0, 0.006], normal: [0, 0, -1] }] },
    });
    expect(plainJob?.exportOptions).not.toHaveProperty('sections');
    expect(cutJob?.exportOptions).toMatchObject({
      sections: { planes: [{ point: [0, 0, 0.006], normal: [0, 0, -1] }] },
    });
    expect(cutJob?.identity).not.toBe(plainJob?.identity);
  });

  it('names what a cut needs when the renderer refuses a section', async () => {
    const fixture = runtimeFixture();
    const clients = clientsFor(fixture, async () => {
      throw new Error('parse: sections: topology: source node 1/mesh 1/primitive 0 contains a degenerate triangle');
    });

    const result = await clients.images.captureImages({
      targetFile: 'main.ts',
      angles: ['isometric'],
      section: { plane: 'xy', offset: 0.006 },
    });

    expect(result.success).toBe(false);
    expect(result.success ? undefined : result.message).toContain(
      'The xy section at 0.006 m could not be rendered: parse: sections: topology: source node 1/mesh 1/primitive 0 contains a degenerate triangle. A section caps the cut',
    );
  });

  it('poses a 3D capture from the mechanism its GLB carries, keys it and lists the coordinates', async () => {
    const fixture = runtimeFixture({
      render: () => rendering({ mimeType: 'model/gltf-binary', content: planetaryGlb() }),
    });
    const clients = clientsFor(fixture);

    await clients.images.captureImages({ targetFile: 'main.ts', angles: ['isometric'] });
    const posed = await clients.images.captureImages({
      targetFile: 'main.ts',
      angles: ['isometric'],
      pose: { animation: { id: 'four-sun-turns', time: 2 } },
    });

    expect(posed).toMatchObject({ success: true, message: 'Posed: sun 360, carrier 90.' });
    const [plainJob, poseJob] = clients.captureJobs();
    expect(poseJob?.identity).not.toBe(plainJob?.identity);
    expect(poseJob?.sourceFormat === 'glb' ? poseJob.geometryHash : undefined).not.toBe(
      plainJob?.sourceFormat === 'glb' ? plainJob.geometryHash : undefined,
    );
    const nodes = glbChunks(poseJob?.content as Uint8Array<ArrayBuffer>)?.json['nodes'] as ReadonlyArray<
      Readonly<Record<string, unknown>>
    >;
    expect(nodes[1]).toHaveProperty('matrix');
  });

  it('captures a saved workbench view from its camera with its cuts, keyed by the record, and says what it left out', async () => {
    const fixture = runtimeFixture();
    const clients = clientsFor(fixture);
    const workbenchView: CaptureWorkbenchView = {
      id: 'front-cut',
      camera: { kind: 'preset', preset: 'front' },
      fieldOfView: 0,
      upDirection: 'z',
      display: {
        surfaces: true,
        lines: true,
        gizmo: false,
        grid: true,
        axes: true,
        matcap: false,
      },
      section: { active: true, cuts: [{ kind: 'plane', plane: 'xz', offset: 0.006, isFlipped: false }] },
    };

    await clients.images.captureImages({ targetFile: 'main.ts', angles: ['isometric'] });
    const result = await clients.images.captureImages({ targetFile: 'main.ts', angles: ['isometric'], workbenchView });

    expect(result).toMatchObject({
      success: true,
      images: [{ angle: 'front' }],
      message:
        'Workbench view front-cut: front preset, orthographic. Section: kept y ≤ 0.006 m; the cut faces are capped. The grid, pinned measurements and components hidden in the viewer are not drawn.',
    });
    const [plainJob, viewJob] = clients.captureJobs();
    expect(viewJob?.identity).not.toBe(plainJob?.identity);
    expect(viewJob?.exportOptions).toMatchObject({
      axes: false,
      camera: { framing: 'bounds', direction: [0, -1, 0], projection: { kind: 'orthographic' } },
      sections: { planes: [{ point: [0, 0.006, 0], normal: [0, -1, 0] }] },
    });
  });

  it('refuses a saved view with a revolution cut before rendering an image', async () => {
    const clients = clientsFor(runtimeFixture());

    await expect(
      clients.images.captureImages({
        targetFile: 'main.ts',
        angles: ['isometric'],
        workbenchView: {
          id: 'wedge',
          camera: { kind: 'preset', preset: 'isometric' },
          fieldOfView: 60,
          upDirection: 'z',
          display: {
            surfaces: true,
            lines: true,
            gizmo: true,
            grid: true,
            axes: true,
            matcap: false,
          },
          section: { active: true, cuts: [{ kind: 'revolution', axis: 'z', origin: [0, 0, 0], start: 0, sweep: 90 }] },
        },
      }),
    ).resolves.toMatchObject({ success: false, errorCode: 'VALIDATION_ERROR' });
    expect(clients.exporter).not.toHaveBeenCalled();
  });

  it('refuses a pose the mechanism cannot take before rendering an image', async () => {
    const fixture = runtimeFixture({
      render: () => rendering({ mimeType: 'model/gltf-binary', content: planetaryGlb() }),
    });
    const clients = clientsFor(fixture);

    await expect(
      clients.images.captureImages({
        targetFile: 'main.ts',
        angles: ['isometric'],
        pose: { animation: { id: 'spin', time: 0 } },
      }),
    ).resolves.toEqual({
      success: false,
      errorCode: 'VALIDATION_ERROR',
      message: "This model's mechanism has no animation spin; it offers four-sun-turns.",
    });
    expect(clients.exporter).not.toHaveBeenCalled();
  });

  it('refuses a section on a 2D view before rendering an image', async () => {
    const fixture = runtimeFixture({
      evaluate: () => evaluation([{ id: 'drawing', title: 'Drawing', mimeType: 'image/svg+xml' }]),
      render: (_path, view) =>
        rendering({ mimeType: 'image/svg+xml', content: '<svg xmlns="http://www.w3.org/2000/svg"></svg>' }, view),
    });
    const clients = clientsFor(fixture);

    await expect(
      clients.images.captureImages({
        targetFile: 'drawing.ts',
        angles: ['isometric'],
        section: { plane: 'xz', offset: 0 },
      }),
    ).resolves.toEqual({
      success: false,
      errorCode: 'VALIDATION_ERROR',
      message: 'section applies to 3D views only; view drawing is a 2D drawing. Omit section for this view.',
    });
    expect(clients.exporter).not.toHaveBeenCalled();
  });
});

describe('createRuntimeAgentClients default view options', () => {
  const optionsRefusal = {
    code: 'VIEW_OPTIONS_INVALID',
    message: 'model option tessellation: Invalid input',
    type: 'kernel',
    severity: 'error',
  } as const;

  it('renders the default view with the options evaluate_model was given', async () => {
    const tessellation = { triangles: 96, vertices: 50, elapsed: 3 };
    const fixture = runtimeFixture({
      render: () => rendering({ mimeType: 'model/gltf-binary', content: glb(), tessellation }),
    });
    const clients = clientsFor(fixture);

    await expect(
      clients.kernelClient.evaluateModel({ targetFile: 'main.ts', options: { tessellation: 'low' } }),
    ).resolves.toMatchObject({ success: true, status: 'ready', views: ['model'], tessellation });
    expect(fixture.viewRequests).toEqual([
      { path: 'main.ts', id: 'model', request: { options: { tessellation: 'low' } } },
    ]);
  });

  it('renders the default view exactly as before when options are omitted', async () => {
    const fixture = runtimeFixture();
    const clients = clientsFor(fixture);

    await expect(clients.kernelClient.evaluateModel({ targetFile: 'main.ts' })).resolves.toEqual({
      success: true,
      status: 'ready',
      kernelIssues: [],
      views: ['model'],
      instances: {},
      exports: {},
    });
    expect(fixture.viewRequests).toEqual([{ path: 'main.ts', id: undefined, request: {} }]);
  });

  it('refuses options the default view rejects with VALIDATION_ERROR, as screenshot does', async () => {
    const fixture = runtimeFixture({
      render: () => ({
        success: false,
        requestId: runtimeRequestIdSchema.parse('render-1'),
        evaluationId: runtimeEvaluationIdSchema.parse('evaluation-1'),
        transient: false,
        issues: [optionsRefusal],
      }),
    });
    const clients = clientsFor(fixture);
    const refusal = {
      success: false,
      errorCode: 'VALIDATION_ERROR',
      message: 'model option tessellation: Invalid input',
    };

    await expect(
      clients.kernelClient.evaluateModel({ targetFile: 'main.ts', options: { tessellation: 'coarse' } }),
    ).resolves.toEqual(refusal);
    await expect(
      clients.images.captureImages({
        targetFile: 'main.ts',
        angles: ['isometric'],
        options: { tessellation: 'coarse' },
      }),
    ).resolves.toEqual(refusal);
    expect(clients.exporter).not.toHaveBeenCalled();
    for (const document of fixture.documents) {
      expect(document.close).toHaveBeenCalledOnce();
    }
  });

  it('refuses options for a model that offers no view instead of ignoring them', async () => {
    const fixture = runtimeFixture({ evaluate: () => evaluation([]) });
    const clients = clientsFor(fixture);

    await expect(
      clients.kernelClient.evaluateModel({ targetFile: 'lib.ts', options: { tessellation: 'low' } }),
    ).resolves.toMatchObject({ success: false, errorCode: 'VALIDATION_ERROR' });
    await expect(clients.kernelClient.evaluateModel({ targetFile: 'lib.ts' })).resolves.toMatchObject({
      success: true,
      status: 'ready',
      views: [],
    });
    expect(fixture.viewRequests).toEqual([]);
  });

  it('asks the runtime for edge lines only when the screenshot asks for them', async () => {
    const fixture = runtimeFixture();
    const clients = clientsFor(fixture);

    await clients.images.captureImages({ targetFile: 'main.ts', angles: ['isometric'], includeEdges: true });
    await clients.images.captureImages({ targetFile: 'main.ts', angles: ['isometric'], includeEdges: false });
    await clients.images.captureImages({ targetFile: 'main.ts', angles: ['isometric'] });

    expect(fixture.viewRequests.map(({ request }) => request)).toEqual([{ content: { includeEdges: true } }, {}, {}]);
    // A false request also tells the image renderer to leave lines out; omission keeps its default.
    expect(clients.captureJobs().map((job) => 'lines' in job.exportOptions)).toEqual([false, true, false]);
  });

  it('refuses edge lines a view cannot carry with VALIDATION_ERROR', async () => {
    const message = 'Content property "includeEdges" is not supported by this route.';
    const clients = clientsFor(
      runtimeFixture({
        render: () => ({
          success: false,
          requestId: runtimeRequestIdSchema.parse('render-1'),
          evaluationId: runtimeEvaluationIdSchema.parse('evaluation-1'),
          transient: false,
          issues: [{ code: 'RUNTIME_CONTENT_UNSUPPORTED', message, type: 'runtime', severity: 'error' }],
        }),
      }),
    );

    await expect(
      clients.images.captureImages({
        targetFile: 'main.ts',
        angles: ['isometric'],
        view: 'drawing',
        includeEdges: true,
      }),
    ).resolves.toEqual({ success: false, errorCode: 'VALIDATION_ERROR', message });
    expect(clients.exporter).not.toHaveBeenCalled();
  });

  it('should ask the export only for the content keys set to true', async () => {
    const fixture = runtimeFixture({
      /* As the runtime does: a route refuses a content key it lacks, even one set to false. */
      export: (_path, to, request) =>
        to === 'stl' && request?.content !== undefined ? contentRefusal('includeTopology') : defaultExport,
    });
    const clients = clientsFor(fixture);

    await clients.graphics.exportModel({ targetFile: 'main.ts', to: 'glb', content: { includeTopology: true } });
    await clients.graphics.exportModel({
      targetFile: 'main.ts',
      to: 'glb',
      content: { includeEdges: false, includeTopology: true },
    });
    await clients.graphics.exportModel({ targetFile: 'main.ts', to: 'glb' });
    await expect(
      clients.graphics.exportModel({ targetFile: 'main.ts', to: 'stl', content: { includeTopology: false } }),
    ).resolves.toMatchObject({ success: true, exportId: 'mesh' });
    await expect(
      clients.graphics.exportModel({ targetFile: 'main.ts', to: 'stl', content: { includeEdges: false } }),
    ).resolves.toMatchObject({ success: true, exportId: 'mesh' });

    const [topology, topologyWithoutEdges, plain, falseTopology, falseEdges] = fixture.documents;
    expect(topology?.export).toHaveBeenCalledWith('glb', { content: { includeTopology: true }, signal: undefined });
    expect(topologyWithoutEdges?.export).toHaveBeenCalledWith('glb', {
      content: { includeTopology: true },
      signal: undefined,
    });
    expect(plain?.export).toHaveBeenCalledWith('glb', { signal: undefined });
    expect(falseTopology?.export).toHaveBeenCalledWith('stl', { signal: undefined });
    expect(falseEdges?.export).toHaveBeenCalledWith('stl', { signal: undefined });
  });

  const route = (
    kernelId: string,
    targetFormat: ExportRoute['targetFormat'],
    keys: readonly RuntimeContentKey[] = [],
  ): ExportRoute => ({
    targetFormat,
    kernelId,
    sourceFormat: targetFormat,
    fidelity: 'mesh',
    exportOptions: { schema: {}, defaults: {} },
    ...(keys.length === 0
      ? {}
      : {
          content: {
            schema: { properties: Object.fromEntries(keys.map((key) => [key, { type: 'boolean' }])) },
            defaults: {},
          },
        }),
  });
  const contentCapabilities: RuntimeCapabilities = {
    transport: {
      descriptor: {
        id: 'in-process',
        wire: 'in-process',
        memory: { geometryDelivery: 'copy', abortSignal: 'wire-notify' },
        fileSystem: 'inline',
      },
    },
    registrations: [],
    renderCapabilities: {},
    routes: [
      route('replicad', 'glb', ['includeEdges', 'includeTopology']),
      route('replicad', 'gltf', ['includeTopology']),
      route('replicad', 'stl'),
      route('picovoxel', 'glb', ['includeTopology']),
      route('picovoxel', 'stl'),
      route('openscad', 'glb'),
      route('openscad', 'stl'),
    ],
  };

  it.each([
    { source: 'replicad', kernelId: 'replicad', remedy: 'Export to glb or gltf to keep includeTopology, or omit it.' },
    { source: 'picovoxel', kernelId: 'picovoxel', remedy: 'Export to glb to keep includeTopology, or omit it.' },
    {
      source: 'openscad',
      kernelId: 'openscad',
      remedy: 'No other export of this source carries includeTopology; omit it.',
    },
    { source: 'a kernel without routes', kernelId: 'build123d', remedy: 'Omit includeTopology for this export.' },
    { source: 'an unknown kernel', kernelId: undefined, remedy: 'Omit includeTopology for this export.' },
  ])('should name the exports that carry refused topology for $source', async ({ kernelId, remedy }) => {
    const fixture = runtimeFixture({
      export: (_path, to, request) =>
        to === 'stl' && request?.content?.includeTopology === true ? contentRefusal('includeTopology') : defaultExport,
      ...(kernelId === undefined ? {} : { kernelId, capabilities: contentCapabilities }),
    });

    await expect(
      clientsFor(fixture).graphics.exportModel({
        targetFile: 'main.ts',
        to: 'stl',
        content: { includeTopology: true },
      }),
    ).resolves.toEqual({
      success: false,
      errorCode: 'VALIDATION_ERROR',
      message: `Content property "includeTopology" is not supported by this route. ${remedy}`,
    });
  });

  it('should add no remedy when the route carries the refused content, whose cause the runtime states', async () => {
    /* The glTF transcoder's refusal: the route carries topology, but Draco compression cannot keep it. */
    const message = 'Draco compression cannot preserve Tau topology metadata. Export without topology.';
    const fixture = runtimeFixture({
      export: () => ({
        success: false,
        issues: [{ code: 'RUNTIME_CONTENT_UNSUPPORTED', message, type: 'runtime', severity: 'error' }],
      }),
      kernelId: 'replicad',
      capabilities: contentCapabilities,
    });

    await expect(
      clientsFor(fixture).graphics.exportModel({
        targetFile: 'main.ts',
        to: 'glb',
        options: { compression: 'draco' },
        content: { includeTopology: true },
      }),
    ).resolves.toEqual({ success: false, errorCode: 'VALIDATION_ERROR', message });
  });

  it('refuses export options the kernel rejects with VALIDATION_ERROR', async () => {
    const clients = clientsFor(
      runtimeFixture({
        export: () => ({
          success: false,
          issues: [{ ...optionsRefusal, code: 'EXPORT_OPTIONS_INVALID', message: 'stl option binary: Invalid input' }],
        }),
      }),
    );

    await expect(
      clients.graphics.exportModel({ targetFile: 'main.ts', to: 'stl', options: { binary: 'yes' } }),
    ).resolves.toEqual({ success: false, errorCode: 'VALIDATION_ERROR', message: 'stl option binary: Invalid input' });
  });
});

describe('createRuntimeParameterAgentClient', () => {
  const fixture = async (
    gate?: Promise<void>,
    options: Readonly<{
      sourceUnit?: boolean;
      unbound?: boolean;
      sourceDigests?: (paths: readonly string[]) => Promise<Readonly<Record<string, string>>>;
    }> = {},
  ) => {
    const target = { authority: 'test', root: '/project', entry: 'main.py' };
    const digest = `sha256:${'1'.repeat(64)}` as Parameters<typeof compileParameterManifest>[0]['dependency'];
    const manifest = await compileParameterManifest({
      declaration: {
        schema: {
          $schema: 'https://json-structure.org/meta/extended/v0/#',
          $id: 'urn:test',
          $uses: ['JSONSchemaUnits'],
          name: 'Parameters',
          type: 'object',
          properties: {
            width: { type: 'double', ...(options.sourceUnit ? { ucumUnit: 'mm' } : {}) },
            // A declared scalar the manifest binds nothing to: only numeric leaves get a binding.
            ...(options.unbound ? { label: { type: 'string' } } : {}),
          },
        },
        defaults: { width: 1, ...(options.unbound ? { label: 'plate' } : {}) },
        ...(options.sourceUnit
          ? {
              bindings: {
                '/width': {
                  parameterId: 'width',
                  quantityKind: 'http://qudt.org/vocab/quantitykind/Length',
                  space: 'linear',
                  unit: 'mm',
                  sourceUnitCapability: 'change-source-unit:preserve-size:v1',
                },
              },
            }
          : {}),
      },
      scope: { kind: 'source', ...target },
      source: { id: 'fixture', version: '1', revision: digest, capability: 'json-structure' },
      dependency: digest,
      middleware: digest,
      ...(options.sourceDigests === undefined ? {} : { sourceFiles: { 'main.py': digest } }),
    });
    const current = resolveParameterSnapshot({
      target,
      manifest,
      path: '.tau/parameters/main.py.json',
      bytes: null,
    });
    let persisted = current;
    const commit = vi.fn(async ({ input }: { input: { proposed: typeof current } }) => {
      await gate;
      persisted = structuredClone(input.proposed);
      const result: CheckedFileWriteResult = { status: 'applied', content: input.proposed.bytes! };
      return result;
    });
    const loads = vi.fn();
    const actor = createActor(
      parameterSetMachine.provide({
        actors: {
          loadParameterSet: createAsyncLogic({
            run: async () => {
              loads();
              return current;
            },
          }),
          commitParameterSet: createAsyncLogic({ run: async ({ input }) => commit({ input }) }),
        } satisfies Partial<ParameterSetActors>,
      }),
      { input: { target } },
    );
    actor.start();
    await waitFor(actor, (snapshot) => snapshot.matches({ open: 'ready' }));
    const adapter = createRuntimeParameterAgentClient({
      parameterActorFor: () => actor,
      mapRuntimeError: (error) => ({ success: false, errorCode: 'VALIDATION_ERROR', message: String(error) }),
      ...(options.sourceDigests === undefined ? {} : { sourceDigests: options.sourceDigests }),
    });
    const request = {
      action: 'propose',
      targetFile: 'main.py',
      requestId: parameterRequestIdSchema.parse('agent:1'),
      expected: current.identity,
      pressure: 'final',
      operation: { kind: 'replace-group-values', group: 'default', values: { width: 5 } },
    } as const;
    return { actor, adapter, request, current, commit, loads, persisted: () => persisted };
  };

  it('preserves operation identity and the complete business outcome', async () => {
    const { actor, adapter, request, commit } = await fixture();
    const result = await adapter.applyParameterOperation({
      ...request,
      expected: { manifestRevision: 'stale' },
    });
    expect(result).toMatchObject({
      success: true,
      outcome: { status: 'rejected', requestId: 'agent:1', code: 'STALE_MANIFEST' },
    });
    expect(commit).not.toHaveBeenCalled();
    actor.stop();
  });

  it('commits a native-value named by group, pointer and value alone on a field with no binding', async () => {
    const { actor, adapter, current, persisted } = await fixture(undefined, { unbound: true });
    await expect(
      adapter.applyParameterOperation({
        action: 'propose',
        targetFile: 'main.py',
        requestId: parameterRequestIdSchema.parse('agent:unbound'),
        expected: current.identity,
        pressure: 'final',
        operation: { kind: 'native-value', group: 'default', pointer: '/label', value: 'rail' },
      }),
    ).resolves.toMatchObject({
      success: true,
      outcome: { status: 'committed', requestId: 'agent:unbound' },
    });
    expect(persisted().entry.groups['default']?.values['label']).toBe('rail');
    actor.stop();
  });

  it('should evaluate an immediate kernel result after the parameter write settles', async () => {
    const { actor, adapter, request, persisted } = await fixture();
    const evaluate = vi.fn(async (): Promise<Evaluation> => {
      const width = persisted().entry.groups['default']?.values['width'];
      if (typeof width !== 'number') {
        throw new TypeError('Expected the settled width to be numeric');
      }
      return {
        success: true,
        id: runtimeEvaluationIdSchema.parse(`width:${width}`),
        transient: false,
        views: [{ id: 'model', title: 'Model', mimeType: 'model/gltf-binary' }],
        exports: [],
        issues: [{ type: 'runtime', code: 'RUNTIME', severity: 'error', message: `width:${width}` }],
      };
    });
    const clients = clientsFor(runtimeFixture({ evaluate }));

    await expect(adapter.applyParameterOperation(request)).resolves.toMatchObject({
      success: true,
      outcome: { status: 'committed' },
    });
    await expect(clients.kernelClient.evaluateModel({ targetFile: 'main.py' })).resolves.toMatchObject({
      success: true,
      status: 'ready',
      kernelIssues: [{ message: 'width:5' }],
    });
    expect(evaluate).toHaveBeenCalledOnce();
    actor.stop();
  });

  it('rejects unknown confirmation/cancellation and preserves a known outcome after abort', async () => {
    const gate = Promise.withResolvers<void>();
    const { actor, adapter, request, commit } = await fixture(gate.promise);
    await Promise.all(
      (['confirm', 'cancel'] as const).map(async (action) => {
        const result = await adapter.applyParameterOperation(
          action === 'confirm'
            ? {
                action,
                targetFile: 'main.py',
                requestId: parameterRequestIdSchema.parse(action),
                planFingerprint: 'unknown',
              }
            : { action, targetFile: 'main.py', requestId: parameterRequestIdSchema.parse(action) },
        );
        expect(result).toMatchObject({ success: true, outcome: { status: 'rejected', requestId: action } });
      }),
    );
    const controller = new AbortController();
    const operation = adapter.applyParameterOperation(request, { signal: controller.signal });
    await vi.waitFor(() => {
      expect(commit).toHaveBeenCalledOnce();
    });
    controller.abort(new Error('reply lost'));
    gate.resolve();
    await expect(operation).resolves.toMatchObject({
      success: true,
      outcome: { status: 'committed', requestId: 'agent:1' },
    });
    actor.stop();
  });

  const proposeSourceUnit = async (adapter: Awaited<ReturnType<typeof fixture>>['adapter']) => {
    // The request is built only from what `get_parameters` returned.
    const read = await adapter.getParameters({ targetFile: 'main.py', detail: 'full' });
    if (!read.success || read.manifest === undefined || read.current === undefined) {
      throw new Error('Expected resolved parameters');
    }
    const manifest = await admitParameterManifest(read.manifest);
    const binding = manifest.bindings['/width'];
    if (binding?.sourceUnitCapability === undefined) {
      throw new Error('Expected a source-unit capable binding');
    }
    const proposed = await adapter.applyParameterOperation({
      action: 'propose',
      targetFile: 'main.py',
      requestId: parameterRequestIdSchema.parse('agent:unit'),
      expected: read.current.identity,
      pressure: 'final',
      operation: {
        kind: 'source-unit',
        mode: 'preserve-size',
        group: 'default',
        pointer: '/width',
        unit: 'cm',
        producerCapability: {
          producer: manifest.source.id,
          sourceRevision: manifest.source.revision,
          capability: binding.sourceUnitCapability,
        },
      },
    });
    if (!proposed.success || proposed.outcome.status !== 'confirmation-required') {
      throw new Error(`Expected a confirmation, got ${JSON.stringify(proposed)}`);
    }
    return proposed.outcome.planFingerprint;
  };

  it('keeps a plan awaiting confirmation across a read in the same mode', async () => {
    const { actor, adapter, commit, loads } = await fixture(undefined, { sourceUnit: true });
    const planFingerprint = await proposeSourceUnit(adapter);
    const loadsBefore = loads.mock.calls.length;
    await expect(
      Promise.all([
        adapter.getParameters({ targetFile: 'main.py' }),
        adapter.getParameters({ targetFile: 'main.py', resolutionMode: 'default' }),
      ]),
    ).resolves.toMatchObject([
      { success: true, status: 'resolved' },
      { success: true, status: 'resolved' },
    ]);
    // A read while a plan waits observes the held snapshot and never reloads it.
    expect(loads.mock.calls.length).toBe(loadsBefore);
    await expect(
      adapter.applyParameterOperation({
        action: 'confirm',
        targetFile: 'main.py',
        requestId: parameterRequestIdSchema.parse('agent:unit'),
        planFingerprint,
      }),
    ).resolves.toMatchObject({ success: true, outcome: { status: 'committed', requestId: 'agent:unit' } });
    expect(commit).toHaveBeenCalledOnce();
    actor.stop();
  });

  it('answers a read from the resolved manifest while its source files are unchanged, and resolves after an edit', async () => {
    let main = `sha256:${'1'.repeat(64)}`;
    const sourceDigests = vi.fn(async (paths: readonly string[]) =>
      Object.fromEntries(paths.map((path) => [path, path === 'main.py' ? main : 'missing'])),
    );
    const { actor, adapter, loads } = await fixture(undefined, { sourceDigests });
    const loadsBefore = loads.mock.calls.length;

    const reads = [
      await adapter.getParameters({ targetFile: 'main.py' }),
      await adapter.getParameters({ targetFile: 'main.py', detail: 'full' }),
    ];
    expect(reads).toMatchObject([
      { success: true, status: 'resolved', parameters: { '/width': { value: 1 } } },
      { success: true, status: 'resolved', detail: 'full' },
    ]);
    expect(loads.mock.calls.length).toBe(loadsBefore);
    expect(sourceDigests).toHaveBeenCalledWith(['main.py']);

    main = `sha256:${'2'.repeat(64)}`;
    await expect(adapter.getParameters({ targetFile: 'main.py' })).resolves.toMatchObject({ status: 'resolved' });
    expect(loads.mock.calls.length).toBe(loadsBefore + 1);
    /* Another admission mode always resolves. */
    await adapter.getParameters({ targetFile: 'main.py', resolutionMode: 'declared-only' });
    expect(loads.mock.calls.length).toBe(loadsBefore + 2);
    actor.stop();
  });

  it('rejects a plan awaiting confirmation when a read changes the admission mode', async () => {
    const { actor, adapter, commit, loads } = await fixture(undefined, { sourceUnit: true });
    await adapter.getParameters({ targetFile: 'main.py' });
    expect(actor.getSnapshot().context.resolution).toBeUndefined();
    const planFingerprint = await proposeSourceUnit(adapter);
    const settled = new Promise<unknown>((resolve) => {
      actor.on('settled', (event) => {
        resolve(event.outcome);
      });
    });
    const loadsBefore = loads.mock.calls.length;
    await expect(
      adapter.getParameters({ targetFile: 'main.py', resolutionMode: 'declared-only' }),
    ).resolves.toMatchObject({
      success: true,
      status: 'unresolved',
      diagnostics: [{ code: 'RESOLUTION_SUPERSEDED' }],
    });
    expect(loads.mock.calls.length).toBe(loadsBefore + 1);
    await expect(settled).resolves.toMatchObject({ status: 'rejected', code: 'STALE_MANIFEST' });
    await expect(
      adapter.applyParameterOperation({
        action: 'confirm',
        targetFile: 'main.py',
        requestId: parameterRequestIdSchema.parse('agent:unit'),
        planFingerprint,
      }),
    ).resolves.toMatchObject({ success: true, outcome: { status: 'rejected', code: 'STALE_PLAN' } });
    expect(commit).not.toHaveBeenCalled();
    actor.stop();
  });

  it('returns a typed unresolved result for an unreadable record', async () => {
    const target = { authority: 'test', root: '/project', entry: 'main.py' };
    const actor = createActor(
      parameterSetMachine.provide({
        actors: {
          loadParameterSet: createAsyncLogic<ParameterSnapshot, ParameterSetLoadInput>({
            run: async () => {
              throw Object.assign(new Error('Saved parameter values are not a valid record.'), {
                code: 'INVALID_RECORD',
                applicationState: 'known-not-applied',
              });
            },
          }),
        } satisfies Partial<ParameterSetActors>,
      }),
      { input: { target } },
    );
    actor.start();
    const adapter = createRuntimeParameterAgentClient({
      parameterActorFor: () => actor,
      mapRuntimeError: (error) => ({ success: false, errorCode: 'VALIDATION_ERROR', message: String(error) }),
    });
    await expect(adapter.getParameters({ targetFile: 'main.py' })).resolves.toMatchObject({
      success: true,
      status: 'unresolved',
      diagnostics: [{ code: 'INVALID_RECORD', severity: 'error', resource: 'main.py' }],
    });
    actor.stop();
  });

  it('reads the values projection by default and the manifest only under detail full', async () => {
    const { actor, adapter, current } = await fixture(undefined, { sourceUnit: true, unbound: true });

    const values = await adapter.getParameters({ targetFile: 'main.py' });
    expect(values).toMatchObject({
      success: true,
      status: 'resolved',
      detail: 'values',
      parameters: {
        '/label': { value: 'plate', default: 'plate' },
        '/width': { value: 1, default: 1, unit: 'mm' },
      },
      current: { identity: current.identity },
    });
    expect(values).not.toHaveProperty('manifest');
    if (values.success && values.status === 'resolved') {
      expect(values.parameters?.['/width']).not.toHaveProperty('unitInferred');
    }

    const full = await adapter.getParameters({ targetFile: 'main.py', detail: 'full' });
    expect(full).toMatchObject({
      success: true,
      status: 'resolved',
      detail: 'full',
      manifest: { revision: current.manifest.revision },
    });
    expect(full).not.toHaveProperty('parameters');
    if (!full.success || full.status !== 'resolved') {
      throw new Error('Expected a resolved full read');
    }
    // The full read is the exact admitted manifest, so it can be admitted again unchanged.
    await expect(admitParameterManifest(full.manifest)).resolves.toMatchObject({ revision: current.manifest.revision });
    expect(JSON.stringify(values).length).toBeLessThan(JSON.stringify(full).length);
    actor.stop();
  });

  it('projects only the wire snapshot, without re-admitting the manifest per read', async () => {
    const { actor, adapter, current } = await fixture();
    const result = await adapter.getParameters({ targetFile: 'main.py' });
    expect(result).toMatchObject({ success: true, status: 'resolved', current: { identity: current.identity } });
    if (!result.success || result.status !== 'resolved' || result.current === undefined) {
      throw new Error('Expected resolved parameters');
    }
    expect(Object.keys(result.current).sort()).toEqual(['entry', 'identity']);
    expect(result.current.identity).toEqual({ manifestRevision: current.manifest.revision });
    actor.stop();
  });
});

describe('createRuntimeAgentClients model render', () => {
  const kernel = (id: string, extensions: readonly string[]): RuntimeCapabilities['registrations'][number] =>
    // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- only the kind and extensions are read.
    ({ kind: 'kernel', id, extensions }) as unknown as RuntimeCapabilities['registrations'][number];
  const modelCapabilities: RuntimeCapabilities = {
    transport: {
      descriptor: {
        id: 'in-process',
        wire: 'in-process',
        memory: { geometryDelivery: 'copy', abortSignal: 'wire-notify' },
        fileSystem: 'inline',
      },
    },
    registrations: [kernel('replicad', ['ts']), kernel('assimp', ['stl', '3mf']), kernel('opencascade', ['step'])],
    renderCapabilities: {},
    routes: [],
  };
  const webp: ExportFile = { name: 'render.webp', mimeType: 'image/webp', bytes: Uint8Array.of(7, 7) };

  /** The fixture, opening an inline source as its one file so the exported-file path can be followed. */
  const renderFixture = (options: RuntimeFixtureOptions = {}) => {
    const fixture = runtimeFixture({ capabilities: modelCapabilities, ...options });
    const inline: Array<Readonly<Record<string, string | Uint8Array<ArrayBuffer>>>> = [];
    const { open } = fixture.runtime;
    fixture.runtime.open = vi.fn<RuntimeAgentClient['open']>((input) => {
      if ('files' in input.source && input.source.files !== undefined) {
        inline.push(input.source.files);
        return open({ ...input, source: { path: Object.keys(input.source.files)[0]! } });
      }
      return open(input);
    });
    return { fixture, inline };
  };

  it('should start the image runtime with one warm-up render as an export starts, before the export settles', async () => {
    let finishExport: (() => void) | undefined;
    const { fixture } = renderFixture({
      export: async () => {
        await new Promise<void>((resolve) => {
          finishExport = resolve;
        });
        return defaultExport;
      },
    });
    const exporter = vi.fn<RuntimeAgentImageExporter>(async () => [webp]);
    const clients = createRuntimeAgentClients({
      runtime: fixture.runtime,
      exportImage: exporter,
      mapRuntimeError: (error) => ({ success: false, errorCode: 'UNKNOWN', message: String(error) }),
      warmImageRuntime: true,
    });

    const exported = clients.graphics.exportModel({ targetFile: 'main.ts', to: 'stl' });
    /* A second call while the first warm-up is under way sends none of its own. */
    clients.graphics.warmModelRender?.();
    await vi.waitFor(() => {
      expect(finishExport).toBeDefined();
    });
    expect(exporter).toHaveBeenCalledOnce();
    const warmup = buildImageWarmup();
    expect(exporter.mock.calls[0]![0]).toMatchObject({
      kind: 'card',
      sourceFormat: 'glb',
      content: warmup.content,
      exportOptions: warmup.exportOptions,
    });
    finishExport!();

    await expect(exported).resolves.toMatchObject({ success: true, renderOutcome: 'made' });
    expect(exporter).toHaveBeenCalledTimes(2);
  });

  it('should ignore a warm-up that fails, and warm nothing unless the host asks', async () => {
    const { fixture } = renderFixture();
    const exporter = vi.fn<RuntimeAgentImageExporter>(async (job) => {
      if (job.sourcePath === 'image-warmup.glb') {
        throw new Error('adapter unavailable');
      }
      return [webp];
    });
    const warmed = createRuntimeAgentClients({
      runtime: fixture.runtime,
      exportImage: exporter,
      mapRuntimeError: (error) => ({ success: false, errorCode: 'UNKNOWN', message: String(error) }),
      warmImageRuntime: true,
    });
    await expect(warmed.graphics.exportModel({ targetFile: 'main.ts', to: 'stl' })).resolves.toMatchObject({
      success: true,
      renderOutcome: 'made',
    });

    const cold = createRuntimeAgentClients({
      runtime: fixture.runtime,
      exportImage: exporter,
      mapRuntimeError: (error) => ({ success: false, errorCode: 'UNKNOWN', message: String(error) }),
    });
    expect(cold.graphics.warmModelRender).toBeUndefined();
    exporter.mockClear();
    await cold.graphics.exportModel({ targetFile: 'main.ts', to: 'stl' });
    expect(exporter.mock.calls.map(([job]) => job.sourcePath)).toEqual(['main.ts']);
  });

  it('should render the display GLB with edges in the card look after an export of the default view', async () => {
    const { fixture } = renderFixture();
    const recordRenderOutcome = vi.fn();
    const exporter = vi.fn<RuntimeAgentImageExporter>(async () => [webp]);
    const clients = createRuntimeAgentClients({
      runtime: fixture.runtime,
      exportImage: exporter,
      mapRuntimeError: (error) => ({ success: false, errorCode: 'UNKNOWN', message: String(error) }),
      recordRenderOutcome,
    });

    const result = await clients.graphics.exportModel({ targetFile: 'main.ts', to: 'stl' });

    expect(result).toMatchObject({ success: true, render: webp, renderOutcome: 'made' });
    /* One document: the export's own, closed once after the render. */
    expect(fixture.documents).toHaveLength(1);
    expect(fixture.documents[0]!.close).toHaveBeenCalledOnce();
    expect(fixture.viewRequests).toEqual([
      { path: 'main.ts', id: undefined, request: { content: { includeEdges: true } } },
    ]);
    expect(exporter).toHaveBeenCalledOnce();
    const [job] = exporter.mock.calls[0]!;
    expect(job).toMatchObject({
      kind: 'card',
      sourceFormat: 'glb',
      format: 'webp',
      sourcePath: 'main.ts',
      geometryHash: 'render-1',
      exportOptions: {
        mode: 'single',
        width: 192,
        height: 144,
        axes: false,
        scaleBar: false,
        quality: 0.85,
        camera: { framing: 'bounds' },
      },
    });
    expect(job.exportOptions).not.toHaveProperty('background');
    expect((job.exportOptions as { lineWidth: number }).lineWidth).toBeGreaterThanOrEqual(1);
    expect(job.signal).toBeInstanceOf(AbortSignal);
    expect(clients.graphics.recordRenderOutcome).toBe(recordRenderOutcome);
  });

  it('should render the exported file itself for a declared export or export options', async () => {
    const step: ExportFile = { name: 'main.step', mimeType: 'model/step', bytes: Uint8Array.of(1, 2, 3) };
    const { fixture, inline } = renderFixture({
      evaluate: () => ({
        ...evaluation(),
        exports: [{ id: 'flat', title: 'Flat pattern', mimeType: 'model/step', extension: 'step' }],
      }),
      export: () => ({ ...defaultExport, exportId: 'flat', files: [step] }),
    });
    const clients = clientsFor(fixture, async () => [webp]);

    await expect(clients.graphics.exportModel({ targetFile: 'main.ts', to: 'flat' })).resolves.toMatchObject({
      success: true,
      render: webp,
      renderOutcome: 'made',
    });
    await expect(
      clients.graphics.exportModel({ targetFile: 'main.ts', to: 'step', options: { tolerance: 0.1 } }),
    ).resolves.toMatchObject({ success: true, renderOutcome: 'made' });

    expect(inline).toEqual([{ 'main.step': step.bytes }, { 'main.step': step.bytes }]);
    expect(fixture.viewRequests.map(({ path }) => path)).toEqual(['main.step', 'main.step']);
    for (const document of fixture.documents) {
      expect(document.close).toHaveBeenCalledOnce();
    }
  });

  it('should fall back to the exported file when the default view is not a 3D model', async () => {
    const { fixture, inline } = renderFixture({
      render: (path) =>
        path === 'main.ts'
          ? rendering({ mimeType: 'image/svg+xml', content: '<svg/>' })
          : rendering({ mimeType: 'model/gltf-binary', content: glb() }),
    });
    const clients = clientsFor(fixture, async () => [webp]);

    await expect(clients.graphics.exportModel({ targetFile: 'main.ts', to: 'stl' })).resolves.toMatchObject({
      render: webp,
      renderOutcome: 'made',
    });
    expect(inline).toEqual([{ 'model.stl': Uint8Array.of(1) }]);
  });

  it('should skip a file no kernel opens and gate an exported file past its size', async () => {
    const { fixture } = renderFixture({
      export: (_path, to) =>
        to === 'csv'
          ? { ...defaultExport, files: [{ name: 'bom.csv', mimeType: 'text/csv', bytes: Uint8Array.of(1) }] }
          : {
              ...defaultExport,
              files: [{ name: 'main.step', mimeType: 'model/step', bytes: new Uint8Array(1024 * 1024 + 1) }],
            },
    });
    const clients = clientsFor(fixture);

    const csv = await clients.graphics.exportModel({ targetFile: 'main.ts', to: 'csv' });
    const step = await clients.graphics.exportModel({ targetFile: 'main.ts', to: 'step', options: { a: 1 } });

    expect(csv).toMatchObject({ success: true, renderOutcome: 'skipped' });
    expect(csv).not.toHaveProperty('render');
    expect(step).toMatchObject({ success: true, renderOutcome: 'too-large' });
    expect(clients.exporter).not.toHaveBeenCalled();
  });

  it("should keep the export and record the renderer's code when the render fails", async () => {
    const clients = clientsFor(renderFixture().fixture, async () => {
      throw Object.assign(new Error('No adapter'), { code: 'adapter-unavailable' });
    });

    const result = await clients.graphics.exportModel({ targetFile: 'main.ts', to: 'stl' });

    expect(result).toMatchObject({
      success: true,
      files: [{ name: 'model.stl' }],
      renderOutcome: 'adapter-unavailable',
    });
    expect(result).not.toHaveProperty('render');
  });

  it('should return the export without a render once the render budget is spent', { timeout: 10_000 }, async () => {
    const clients = clientsFor(
      renderFixture().fixture,
      async (job) =>
        new Promise((_resolve, reject) => {
          job.signal?.addEventListener('abort', () => {
            reject(new Error('aborted'));
          });
        }),
    );

    const started = performance.now();
    const result = await clients.graphics.exportModel({ targetFile: 'main.ts', to: 'stl' });

    expect(result).toMatchObject({ success: true, renderOutcome: 'timeout' });
    expect(performance.now() - started).toBeGreaterThanOrEqual(1900);
  });

  it('should render a project model file through its import kernel, and never throw', async () => {
    const { fixture } = renderFixture({
      render: (path) =>
        path === 'broken.step'
          ? {
              success: false,
              requestId: runtimeRequestIdSchema.parse('r'),
              evaluationId: runtimeEvaluationIdSchema.parse('e'),
              transient: false,
              issues: [],
            }
          : rendering({ mimeType: 'model/gltf-binary', content: glb() }, undefined, `hash:${path}`),
    });
    const clients = clientsFor(fixture, async () => [webp]);
    const { signal } = new AbortController();

    await expect(clients.graphics.renderModelFile!({ path: 'cad/plate.step' }, signal)).resolves.toEqual({
      render: webp,
      outcome: 'made',
    });
    expect(fixture.open).toHaveBeenCalledWith(
      expect.objectContaining({ source: { path: 'cad/plate.step' }, watch: false }),
    );
    expect(clients.exporter.mock.calls[0]![0]).toMatchObject({ kind: 'card', geometryHash: 'hash:cad/plate.step' });
    await expect(clients.graphics.renderModelFile!({ path: 'broken.step' }, signal)).resolves.toEqual({
      outcome: 'parse',
    });
    await expect(clients.graphics.renderModelFile!({ path: 'notes.pdf' }, signal)).resolves.toEqual({
      outcome: 'skipped',
    });
    await expect(clients.graphics.renderModelFile!({ path: '../outside.step' }, signal)).resolves.toEqual({
      outcome: 'skipped',
    });
    fixture.runtime.open = vi.fn(() => {
      throw new Error('import failed');
    });
    await expect(clients.graphics.renderModelFile!({ path: 'cad/plate.step' }, signal)).resolves.toEqual({
      outcome: 'parse',
    });
    for (const document of fixture.documents) {
      expect(document.close).toHaveBeenCalledOnce();
    }
  });
});
