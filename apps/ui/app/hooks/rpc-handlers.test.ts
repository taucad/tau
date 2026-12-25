// @vitest-environment node
/* oxlint-disable max-lines -- RPC adapter coverage shares one typed actor/service fixture matrix. */
import { testChatId } from '#services/agent-ids.fixture.js';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createHash } from 'node:crypto';
import type * as ChatRpc from '@taucad/chat/rpc';
import type * as AwaitFreshRender from '#machines/await-fresh-render.js';
import { rpcClientErrorCode, rpcClientErrorCodeSchema } from '@taucad/chat';
import { fromMemoryFs } from '@taucad/runtime/filesystem';
import type { Rendering } from '@taucad/runtime';
import type { DirectoryStatRow } from '@taucad/filesystem';
import type { FileEntry, FileStat } from '@taucad/types';
import type { ListedDirectoryEntry } from '@taucad/fs-client/directory-listing';
import { FileNotFoundError } from '@taucad/fs-client/file-content-errors';
import { rpcName } from '@taucad/chat/constants';
import type { RpcHandlerDependencies, RpcCallInput } from '#hooks/rpc-handlers.js';
import { omittedSectionCutsNotice } from '#services/headless-capture.js';
import type { SectionCut } from '@taucad/viewer/graphics/section-cuts';
import { workbenchPaths, workbenchRecords } from '@taucad/workbench';
import { buildViewerCaptureImageOptions } from '@taucad/agent-tools/capture';
import { runtimeEvaluationIdSchema, runtimeRequestIdSchema } from '@taucad/runtime/types';

type RpcDependencies = ChatRpc.RpcDependencies;
type RpcFileSystem = ChatRpc.RpcFileSystem;

const gltfRendering = {
  success: true,
  view: 'model',
  artifact: { mimeType: 'model/gltf-binary', content: new Uint8Array([1]) },
  hash: 'geometry-hash',
  requestId: runtimeRequestIdSchema.parse('request-1'),
  evaluationId: runtimeEvaluationIdSchema.parse('evaluation-1'),
  transient: false,
  issues: [],
} satisfies Rendering;
const presentationGltfRendering = {
  ...gltfRendering,
  artifact: {
    mimeType: 'model/gltf-binary',
    content: new TextEncoder().encode(
      JSON.stringify({
        scene: 0,
        scenes: [{ nodes: [0, 1] }],
        nodes: [{ mesh: 0 }, { mesh: 1 }],
        meshes: [{ primitives: [{}] }, { primitives: [{}] }],
      }),
    ),
  },
  hash: 'presentation-geometry-hash',
} satisfies Rendering;
const captureWebp = (index = 0): Uint8Array<ArrayBuffer> => {
  const bytes = new Uint8Array(31);
  bytes.set(new TextEncoder().encode('RIFF'), 0);
  bytes.set(new TextEncoder().encode('WEBP'), 8);
  bytes.set(new TextEncoder().encode('VP8X'), 12);
  bytes.set([0x3f, 0x06, 0], 24);
  bytes.set([0x3f, 0x06, 0], 27);
  bytes[30] = index;
  return bytes;
};
const captureDataUrl = (index = 0): string =>
  `data:image/webp;base64,${Buffer.from(captureWebp(index)).toString('base64')}`;
const capturePng = (): Uint8Array<ArrayBuffer> => {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, 1600);
  view.setUint32(20, 1600);
  return bytes;
};

// ===================================================================
// Module mocks
// ===================================================================

let capturedDeps: RpcDependencies | undefined;

const rpcDispatcherMocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
}));

vi.mock('@taucad/chat/rpc', async (importOriginal) => {
  const actual = await importOriginal<typeof ChatRpc>();
  return {
    ...actual,
    createRpcDispatcher: (deps: RpcDependencies) => {
      capturedDeps = deps;
      return { dispatch: rpcDispatcherMocks.dispatch };
    },
  };
});

const ledgerMocks = vi.hoisted(() => ({
  recordRpcOutcome: vi.fn(),
}));

vi.mock('@taucad/chat-ui/services/rpc-ledger', () => ({
  recordRpcOutcome: ledgerMocks.recordRpcOutcome,
}));

const mockWaitFor = vi.fn<(...args: unknown[]) => Promise<unknown>>();
vi.mock('#machines/await-fresh-render.js', async (importOriginal) => {
  const actual = await importOriginal<typeof AwaitFreshRender>();
  return {
    ...actual,
    awaitFreshRender: async (...args: unknown[]) => mockWaitFor(...args),
  };
});

const { createRpcHandlers } = await import('#hooks/rpc-handlers.js');
const actualChatRpc = await vi.importActual<{
  handleEditFile: typeof ChatRpc.handleEditFile;
  handleGlobSearch: typeof ChatRpc.handleGlobSearch;
}>('@taucad/chat/rpc');

// ===================================================================
// Factories
// ===================================================================

type FileEntryOptions = {
  path: string;
  name: string;
  type: 'file' | 'dir';
  size?: number;
};

function createFileEntry(options: FileEntryOptions): FileEntry {
  if (options.type === 'dir') {
    return {
      path: options.path,
      name: options.name,
      type: 'dir',
      size: options.size ?? 100,
      mtimeMs: 0,
      isLoaded: false,
    };
  }

  return {
    path: options.path,
    name: options.name,
    type: 'file',
    size: options.size ?? 100,
    mtimeMs: 0,
    isLoaded: false,
    contentKind: 'text',
    lineCount: 1,
  };
}

const textFileStat = (size = 0, mtimeMs = Date.now(), lineCount = 1): FileStat => ({
  type: 'file',
  size,
  mtimeMs,
  contentKind: 'text',
  lineCount,
});

const textDirectoryEntry = (
  name: string,
  path: string,
  options: {
    readonly size: number;
    readonly mtimeMs: number;
    readonly lineCount?: number;
  },
): ListedDirectoryEntry => ({
  name,
  path,
  isFolder: false,
  size: options.size,
  mtimeMs: options.mtimeMs,
  contentKind: 'text',
  lineCount: options.lineCount ?? 1,
});

type FileManagerWriteCall = [string, Uint8Array<ArrayBuffer>, { source: string }];

function createMockTreeService(tree?: Map<string, FileEntry>) {
  const _tree = tree ?? new Map<string, FileEntry>();
  const listDirectory = vi.fn(async (_path: string): Promise<readonly ListedDirectoryEntry[]> => []);
  return {
    getTreeSnapshot: () => _tree,
    exists: vi.fn(async (path: string) => _tree.has(path)),
    listDirectory,
    listDirectoryExact: vi.fn(async (path: string): Promise<DirectoryStatRow[]> => {
      const entries = await listDirectory(path);
      return entries.map((entry) => {
        const common = { name: entry.name, size: entry.size, mtimeMs: entry.mtimeMs };
        if (entry.isFolder) {
          return { ...common, type: 'dir' };
        }
        return entry.contentKind === 'text'
          ? { ...common, type: 'file', contentKind: 'text', lineCount: entry.lineCount ?? 1 }
          : { ...common, type: 'file', contentKind: 'binary' };
      });
    }),
  };
}

type MockTreeService = ReturnType<typeof createMockTreeService>;

function createMockFileManager() {
  const readFile = vi
    .fn<(path: string) => Promise<Uint8Array<ArrayBuffer>>>()
    .mockRejectedValue(new FileNotFoundError('missing', { path: workbenchPaths.entries }));
  return {
    fileManagerRef: { getSnapshot: () => ({ context: { rootDirectory: '/projects/proj-test' } }) },
    workbenchFiles: {
      writeFileChecked: vi.fn<RpcHandlerDependencies['fileManager']['workbenchFiles']['writeFileChecked']>(),
      deleteFileChecked: vi.fn<RpcHandlerDependencies['fileManager']['workbenchFiles']['deleteFileChecked']>(),
    },
    readFile,
    /* The raw path (D17) answers an owned copy of what this fake's `readFile` is told to answer, binaries included. */
    readRawBytes: vi.fn<(path: string, options?: { sizeLimit?: number }) => Promise<Uint8Array<ArrayBuffer>>>(
      async (path) => new Uint8Array(await readFile(path)),
    ),
    writeFile: vi
      .fn<(path: string, data: Uint8Array<ArrayBuffer>, options: { source: string }) => Promise<void>>()
      .mockResolvedValue(undefined),
    deleteFile: vi.fn<(path: string, options: { source: string }) => Promise<void>>().mockResolvedValue(undefined),
    stat: vi.fn<(path: string) => Promise<FileStat>>().mockResolvedValue(textFileStat()),
    whenServicesReady: vi.fn<() => Promise<{ treeService: MockTreeService }>>(),
    runtimeFileSystem: fromMemoryFs(),
  };
}

function createMockProjectRef(options?: {
  geometryUnits?: Map<string, unknown>;
  viewGraphics?: Map<string, unknown>;
  mainEntryPath?: string;
}) {
  return {
    getSnapshot: vi.fn().mockReturnValue({
      context: {
        projectId: 'proj-test',
        geometryUnits: options?.geometryUnits ?? new Map<string, unknown>(),
        viewGraphics: options?.viewGraphics ?? new Map<string, unknown>(),
        mainEntryPath: options?.mainEntryPath ?? 'main.scad',
      },
    }),
    send: vi.fn(),
    on: vi.fn().mockReturnValue({ unsubscribe: vi.fn() }),
    subscribe: vi.fn().mockReturnValue({ unsubscribe: vi.fn() }),
    getPersistedSnapshot: vi.fn(),
    [Symbol.observable]: vi.fn(),
    id: 'mock-build',
    sessionId: 'mock-session',
    start: vi.fn(),
    stop: vi.fn(),
    system: {},
    src: undefined,
  };
}

function createMockCadUnit(options?: {
  rendering?: Rendering;
  kernelIssues?: Map<string, Array<{ message: string; type: string; severity: string }>>;
  value?: string;
  kernelClient?: unknown;
  entryPath?: string;
  parameters?: Record<string, unknown>;
  latestRenderingOutcome?: 'success' | 'failure';
  document?: { export: ReturnType<typeof vi.fn>; view?: ReturnType<typeof vi.fn> } | false;
  views?: ReadonlyArray<Readonly<{ id: string; title: string; mimeType: string }>>;
}) {
  const rendering = options?.rendering ?? gltfRendering;
  const evaluation = {
    success: true,
    id: 'evaluation-1',
    transient: false,
    issues: [],
    views: options?.views ?? [
      {
        id: rendering.view ?? 'model',
        title: 'Model',
        mimeType: rendering.success ? rendering.artifact.mimeType : 'model/gltf-binary',
      },
    ],
    exports: [{ id: 'stl', title: 'STL', mimeType: 'model/stl', extension: 'stl' }],
  };
  const snapshot = {
    value: options?.value ?? 'idle',
    context: {
      rendering,
      lastProjection: rendering,
      evaluation,
      document: options?.document === false ? undefined : (options?.document ?? { export: vi.fn() }),
      latestRenderingOutcome: options?.latestRenderingOutcome ?? 'success',
      kernelIssues:
        options?.kernelIssues ?? new Map<string, Array<{ message: string; type: string; severity: string }>>(),
      ...(options?.kernelClient === undefined ? {} : { kernelClient: options.kernelClient }),
      entryPath: options?.entryPath,
      parameters: options?.parameters ?? {},
      units: { length: 'mm' },
    },
    hasTag: () => options?.value === 'error',
  };
  return {
    getSnapshot: vi.fn(() => snapshot),
    send: vi.fn(),
    on: vi.fn().mockReturnValue({ unsubscribe: vi.fn() }),
    subscribe: vi.fn().mockReturnValue({ unsubscribe: vi.fn() }),
    id: 'mock-cad',
    sessionId: 'mock-cad-session',
    start: vi.fn(),
    stop: vi.fn(),
    system: {},
    src: undefined,
  };
}

let lastTreeService: MockTreeService | undefined;

function buildDeps(overrides?: {
  fileManager?: ReturnType<typeof createMockFileManager>;
  fileTree?: Map<string, FileEntry>;
  projectRef?: ReturnType<typeof createMockProjectRef>;
  headlessImageService?: RpcHandlerDependencies['headlessImageService'];
  treeService?: MockTreeService;
  createGeoSpecClient?: RpcHandlerDependencies['createGeoSpecClient'];
}): RpcDependencies {
  capturedDeps = undefined;

  const ts = overrides?.treeService ?? createMockTreeService(overrides?.fileTree);
  lastTreeService = ts;

  const mockFm = overrides?.fileManager ?? createMockFileManager();
  vi.mocked(mockFm.whenServicesReady).mockResolvedValue({ treeService: ts });

  createRpcHandlers({
    chatId: testChatId('chat_rpc_handlers_test_deps'),
    routeKey: 'wc_rpcledgercopy',
    fileManager: mockFm as RpcHandlerDependencies['fileManager'],
    projectRef: (overrides?.projectRef ?? createMockProjectRef()) as unknown as RpcHandlerDependencies['projectRef'],
    headlessImageService: overrides?.headlessImageService,
    createGeoSpecClient: overrides?.createGeoSpecClient,
  });

  return capturedDeps!;
}

/** Extracts typed write args from the mock's call history. */
function getWriteCall(mockFm: ReturnType<typeof createMockFileManager>, index = 0): FileManagerWriteCall {
  return mockFm.writeFile.mock.calls[index]! as FileManagerWriteCall;
}

// ===================================================================
// Tests
// ===================================================================

describe('rpc-handlers', () => {
  beforeEach(() => {
    capturedDeps = undefined;
    mockWaitFor.mockReset();
    rpcDispatcherMocks.dispatch.mockReset();
    ledgerMocks.recordRpcOutcome.mockReset();
  });

  // ===============================================================
  // createBrowserRpcFileSystem
  // ===============================================================

  describe('createBrowserRpcFileSystem', () => {
    let fileSystem: RpcFileSystem;
    let mockFm: ReturnType<typeof createMockFileManager>;
    let fileTree: Map<string, FileEntry>;

    beforeEach(() => {
      mockFm = createMockFileManager();
      fileTree = new Map<string, FileEntry>();
      const deps = buildDeps({ fileManager: mockFm, fileTree });
      fileSystem = deps.fileSystem;
    });

    it('refuses to read or write over a large-object placeholder, retryably (open first, model waits)', async () => {
      const pointer = new TextEncoder().encode(
        `version https://git-lfs.github.com/spec/v1\noid sha256:${'a'.repeat(64)}\nsize 12\n`,
      );
      mockFm.readFile.mockResolvedValue(pointer);
      mockFm.stat.mockResolvedValue({ ...textFileStat(), size: pointer.byteLength });
      await expect(fileSystem.readFile('models/part.step')).rejects.toMatchObject({
        code: 'OPERATION_TIMEOUT',
        retryable: true,
      });
      await expect(fileSystem.writeFile('models/part.step', 'solid mine')).rejects.toMatchObject({ retryable: true });
      expect(mockFm.writeFile).not.toHaveBeenCalled();
    });

    it('reads owned exact binary bytes without text decoding', async () => {
      const bytes = new Uint8Array([0, 255, 239, 187, 191]);
      mockFm.readFile.mockResolvedValue(bytes);
      const result = await fileSystem.readBinaryFile('part.glb');
      expect(result).toEqual(bytes);
      result[0] = 42;
      expect(bytes[0]).toBe(0);
    });

    it('reads a binary artifact intact through the raw path at the binary read limit (L3 D-3)', async () => {
      const glb = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0, 0, 0xff, 0x80]);
      mockFm.readFile.mockResolvedValue(glb);
      mockFm.stat.mockResolvedValue({ ...textFileStat(), size: glb.byteLength });

      await expect(fileSystem.readBinaryFile('exports/part.glb')).resolves.toEqual(glb);
      expect(mockFm.readRawBytes).toHaveBeenCalledWith('exports/part.glb', { sizeLimit: 256 * 1024 * 1024 });
    });

    it('rejects foreign paths and oversized binary reads before reading content', async () => {
      await expect(fileSystem.readBinaryFile('../foreign.glb')).rejects.toThrow();
      expect(mockFm.stat).not.toHaveBeenCalled();
      mockFm.stat.mockResolvedValue(textFileStat(256 * 1024 * 1024 + 1));
      await expect(fileSystem.readBinaryFile('part.glb')).rejects.toMatchObject({ code: 'RESULT_TOO_LARGE' });
      expect(mockFm.readFile).not.toHaveBeenCalled();
    });

    it('routes checked mutations through the owning live root', async () => {
      mockFm.workbenchFiles.writeFileChecked.mockResolvedValue({ status: 'applied', content: new Uint8Array([1]) });
      mockFm.workbenchFiles.deleteFileChecked.mockResolvedValue({ status: 'applied', content: new Uint8Array() });
      await fileSystem.writeFileChecked({
        path: 'views/front.json',
        data: '{}',
        preconditions: [{ path: 'views/front.json', expected: null }],
      });
      await fileSystem.deleteFileChecked({
        path: 'views/front.json',
        preconditions: [{ path: 'views/front.json', expected: '{}' }],
      });
      expect(mockFm.workbenchFiles.writeFileChecked).toHaveBeenCalledWith({
        path: '/projects/proj-test/views/front.json',
        data: '{}',
        preconditions: [{ path: '/projects/proj-test/views/front.json', expected: null }],
      });
      expect(mockFm.workbenchFiles.deleteFileChecked).toHaveBeenCalledWith({
        path: '/projects/proj-test/views/front.json',
        preconditions: [{ path: '/projects/proj-test/views/front.json', expected: '{}' }],
      });
      await expect(
        fileSystem.deleteFileChecked({ path: '../escape', preconditions: [{ path: '../escape', expected: null }] }),
      ).rejects.toThrow();
      expect(mockFm.workbenchFiles.deleteFileChecked).toHaveBeenCalledTimes(1);
    });

    /* W3 a4: this client has no ranged read, so a stat past the line-count cap reports the size alone. */
    it('should stat a file past the line-count cap by its size alone, reading none of it', async () => {
      mockFm.stat.mockResolvedValueOnce({ type: 'file', size: 5_000_000, mtimeMs: 100 });

      const stat = await fileSystem.stat('assets/scan.bin');

      expect(stat).toStrictEqual({
        size: 5_000_000,
        isDirectory: false,
        createdAt: new Date(100).toISOString(),
        modifiedAt: new Date(100).toISOString(),
      });
      expect(mockFm.readFile).not.toHaveBeenCalled();
    });

    /*
     * A pending row's size is not its bytes' (D9): a placeholder's is the object's, and one its root has not declared
     * yet is the pointer's own. Its facts are never measured from a read, which would fetch the object or refuse.
     */
    it('should stat a pending file by its size alone, reading none of it', async () => {
      mockFm.stat.mockResolvedValueOnce({ type: 'file', size: 11, mtimeMs: 100, pending: true });

      const stat = await fileSystem.stat('models/part.step');

      expect(stat).toStrictEqual({
        size: 11,
        isDirectory: false,
        createdAt: new Date(100).toISOString(),
        modifiedAt: new Date(100).toISOString(),
      });
      expect(mockFm.readRawBytes).not.toHaveBeenCalled();
    });

    /* Review L1: past the cap the stat carries no kind, so the text read itself refuses a binary by its head. */
    it('should refuse a text read of a binary past the line-count cap by its 512 B head', async () => {
      const bytes = new Uint8Array(5_000_000);
      bytes.fill(0x41);
      bytes[100] = 0;
      mockFm.readFile.mockResolvedValueOnce(bytes);

      await expect(fileSystem.readFile('assets/scan.bin')).rejects.toMatchObject({
        code: rpcClientErrorCode.ioError,
        message: 'File is binary (5000000 bytes) and cannot be read as text.',
      });
    });

    it('rejects malformed UTF-8 record bytes with a typed error', async () => {
      mockFm.readFile.mockResolvedValue(new Uint8Array([0xc3, 0x28]));
      await expect(fileSystem.readFile('views/bad.json')).rejects.toMatchObject({ code: 'INVALID_TEXT_ENCODING' });
    });

    it('preserves a UTF-8 BOM in text read for checked record preconditions', async () => {
      const content = '\uFEFF{"version":1}';
      mockFm.readFile.mockResolvedValue(new TextEncoder().encode(content));
      await expect(fileSystem.readFile('.tau/workbench/layout.json')).resolves.toBe(content);
    });

    // ----- readFile -----

    describe('readFile', () => {
      it('should decode binary data to UTF-8 text', async () => {
        const encoded = new TextEncoder().encode('hello world');
        mockFm.readFile.mockResolvedValue(encoded);

        const result = await fileSystem.readFile('test.txt');

        expect(result).toBe('hello world');
        expect(mockFm.readFile).toHaveBeenCalledWith('test.txt');
      });

      it('should handle multi-byte UTF-8 characters', async () => {
        const text = '日本語テスト 🚀';
        const encoded = new TextEncoder().encode(text);
        mockFm.readFile.mockResolvedValue(encoded);

        const result = await fileSystem.readFile('unicode.txt');

        expect(result).toBe(text);
      });

      it('should propagate errors from fileManager', async () => {
        mockFm.readFile.mockRejectedValue(new Error('ENOENT'));

        await expect(fileSystem.readFile('missing.txt')).rejects.toThrow('ENOENT');
      });
    });

    // ----- writeFile -----

    describe('writeFile', () => {
      it('should encode text to binary and write with machine source', async () => {
        await fileSystem.writeFile('output.txt', 'file content');

        expect(mockFm.writeFile).toHaveBeenCalledOnce();
        const [path, data, options] = getWriteCall(mockFm);
        expect(path).toBe('output.txt');
        expect(new TextDecoder().decode(data)).toBe('file content');
        expect(options).toEqual({ source: 'machine' });
      });

      it('should handle empty content', async () => {
        await fileSystem.writeFile('empty.txt', '');

        const [, data] = getWriteCall(mockFm);
        expect(data.byteLength).toBe(0);
      });
    });

    // ----- writeBinaryFile -----

    describe('writeBinaryFile', () => {
      it('should write a copy that does not share the original ArrayBuffer', async () => {
        const original = new Uint8Array([0x67, 0x6c, 0x54, 0x46]);

        await fileSystem.writeBinaryFile('model.glb', original);

        expect(mockFm.writeFile).toHaveBeenCalledOnce();
        const [path, written, options] = getWriteCall(mockFm);
        expect(path).toBe('model.glb');
        expect(options).toEqual({ source: 'machine' });
        expect(written.buffer).not.toBe(original.buffer);
        expect(written).toEqual(original);
      });

      it('should not corrupt the original Uint8Array after write', async () => {
        const original = new Uint8Array([1, 2, 3, 4, 5]);
        const snapshot = new Uint8Array(original);

        await fileSystem.writeBinaryFile('data.bin', original);

        expect(original).toEqual(snapshot);
        expect(original.byteLength).toBe(5);
        expect(original.buffer.byteLength).toBe(5);
      });

      it('should correctly copy a view with non-zero byteOffset', async () => {
        const pool = new ArrayBuffer(16);
        const view = new Uint8Array(pool, 4, 4);
        view.set([0x67, 0x6c, 0x54, 0x46]);

        await fileSystem.writeBinaryFile('offset.glb', view);

        const [, written] = getWriteCall(mockFm);
        expect(written.byteLength).toBe(4);
        expect(written).toEqual(new Uint8Array([0x67, 0x6c, 0x54, 0x46]));
        expect(written.byteOffset).toBe(0);
      });

      it('should handle empty data', async () => {
        const empty = new Uint8Array(0);

        await fileSystem.writeBinaryFile('empty.bin', empty);

        const [, written] = getWriteCall(mockFm);
        expect(written.byteLength).toBe(0);
      });
    });

    // ----- deleteFile -----

    describe('deleteFile', () => {
      it('should delete with machine source', async () => {
        await fileSystem.deleteFile('obsolete.txt');

        expect(mockFm.deleteFile).toHaveBeenCalledWith('obsolete.txt', { source: 'machine' });
      });
    });

    // ----- readdir -----

    describe('readdir', () => {
      it('should surface exact size and modifiedAt from the composed listing', async () => {
        const writtenAt = Date.UTC(2026, 0, 15, 12, 30, 0);
        vi.mocked(lastTreeService!.listDirectory).mockResolvedValueOnce([
          textDirectoryEntry('main.ts', 'src/main.ts', { size: 1234, mtimeMs: writtenAt, lineCount: 12 }),
          textDirectoryEntry('utils.ts', 'src/utils.ts', { size: 56, mtimeMs: writtenAt, lineCount: 3 }),
          { name: 'lib', path: 'src/lib', isFolder: true, size: 0, mtimeMs: writtenAt },
        ]);

        const entries = await fileSystem.readdir('src');

        expect(lastTreeService!.listDirectory).toHaveBeenCalledWith('src');
        expect(lastTreeService!.listDirectoryExact).toHaveBeenCalledWith('src');
        expect(entries).toEqual([
          {
            name: 'main.ts',
            type: 'file',
            size: 1234,
            contentKind: 'text',
            lineCount: 12,
            modifiedAt: new Date(writtenAt).toISOString(),
          },
          {
            name: 'utils.ts',
            type: 'file',
            size: 56,
            contentKind: 'text',
            lineCount: 3,
            modifiedAt: new Date(writtenAt).toISOString(),
          },
          { name: 'lib', type: 'dir', size: 0, modifiedAt: new Date(writtenAt).toISOString() },
        ]);
      });

      it('should omit modifiedAt when stat fan-out fell back to a zero mtime', async () => {
        vi.mocked(lastTreeService!.listDirectory).mockResolvedValueOnce([
          textDirectoryEntry('orphan.ts', 'src/orphan.ts', { size: 0, mtimeMs: 0 }),
        ]);

        const entries = await fileSystem.readdir('src');

        expect(entries).toEqual([{ name: 'orphan.ts', type: 'file', size: 0, contentKind: 'text', lineCount: 1 }]);
      });

      it('should use exact listing counts even when the UI cache appears known', async () => {
        vi.mocked(lastTreeService!.listDirectory).mockResolvedValueOnce([
          textDirectoryEntry('main.ts', 'src/main.ts', { size: 5, mtimeMs: 100, lineCount: 1 }),
        ]);
        vi.mocked(lastTreeService!.listDirectoryExact).mockResolvedValueOnce([
          { name: 'main.ts', type: 'file', size: 5, mtimeMs: 100, contentKind: 'text', lineCount: 4 },
        ]);

        await expect(fileSystem.readdir('src')).resolves.toEqual([
          {
            name: 'main.ts',
            type: 'file',
            size: 5,
            modifiedAt: new Date(100).toISOString(),
            contentKind: 'text',
            lineCount: 4,
          },
        ]);
        expect(lastTreeService!.listDirectory).not.toHaveBeenCalled();
      });

      it('should list a pending file by its size alone, reading none of it', async () => {
        vi.mocked(lastTreeService!.listDirectoryExact).mockResolvedValueOnce([
          { name: 'part.step', type: 'file', size: 130, mtimeMs: 100, pending: true },
        ]);

        await expect(fileSystem.readdir('models')).resolves.toEqual([
          { name: 'part.step', type: 'file', size: 130, modifiedAt: new Date(100).toISOString() },
        ]);
        expect(mockFm.readRawBytes).not.toHaveBeenCalled();
      });

      /* I7: a row a tree write has yet to land is not on disk; the agent could not read it, so it is not listed. */
      it('should leave out a row a tree write has yet to land, and a folder only such rows make', async () => {
        vi.mocked(lastTreeService!.listDirectoryExact).mockResolvedValueOnce([
          { name: 'main.ts', type: 'file', size: 5, mtimeMs: 100, contentKind: 'text', lineCount: 1 },
          { name: 'gear.ts', type: 'file', size: 300, mtimeMs: 0, pending: true, arriving: true },
          { name: 'lib', type: 'dir', size: 0, mtimeMs: 0, pending: true, arriving: true },
        ]);

        const entries = await fileSystem.readdir('src');

        expect(entries.map(({ name }) => name)).toEqual(['main.ts']);
      });

      it('should report a cached binary file as text after an external replacement', async () => {
        vi.mocked(lastTreeService!.listDirectory).mockResolvedValueOnce([
          { name: 'part.dat', path: 'src/part.dat', isFolder: false, size: 5, mtimeMs: 100, contentKind: 'binary' },
        ]);
        vi.mocked(lastTreeService!.listDirectoryExact).mockResolvedValueOnce([
          { name: 'part.dat', type: 'file', size: 5, mtimeMs: 100, contentKind: 'text', lineCount: 4 },
        ]);

        await expect(fileSystem.readdir('src')).resolves.toEqual([
          {
            name: 'part.dat',
            type: 'file',
            size: 5,
            modifiedAt: new Date(100).toISOString(),
            contentKind: 'text',
            lineCount: 4,
          },
        ]);
        expect(lastTreeService!.listDirectory).not.toHaveBeenCalled();
      });

      it('should use current membership after external addition and deletion', async () => {
        vi.mocked(lastTreeService!.listDirectory).mockResolvedValueOnce([
          textDirectoryEntry('deleted.ts', 'src/deleted.ts', { size: 5, mtimeMs: 100, lineCount: 1 }),
        ]);
        vi.mocked(lastTreeService!.listDirectoryExact).mockResolvedValueOnce([
          { name: 'added.ts', type: 'file', size: 5, mtimeMs: 100, contentKind: 'text', lineCount: 4 },
        ]);

        await expect(fileSystem.readdir('src')).resolves.toEqual([
          {
            name: 'added.ts',
            type: 'file',
            size: 5,
            modifiedAt: new Date(100).toISOString(),
            contentKind: 'text',
            lineCount: 4,
          },
        ]);
        expect(lastTreeService!.listDirectory).not.toHaveBeenCalled();
      });

      it('should return empty array when no entries exist', async () => {
        vi.mocked(lastTreeService!.listDirectory).mockResolvedValueOnce([]);

        const entries = await fileSystem.readdir('lib');

        expect(entries).toEqual([]);
      });

      it('should preserve directory entries from the stat-aware tree call', async () => {
        vi.mocked(lastTreeService!.listDirectory).mockResolvedValueOnce([
          { name: 'components', path: 'src/components', isFolder: true, size: 0, mtimeMs: 0 },
        ]);

        const entries = await fileSystem.readdir('src');

        expect(entries).toEqual([expect.objectContaining({ name: 'components', type: 'dir' })]);
      });

      it('should exclude composed source directories from implicit agent search', async () => {
        const dependencyProvenance = { source: 'dependencies', versioned: false, agentAccess: 'read-only' } as const;
        const projectProvenance = { source: 'project', versioned: true, agentAccess: 'read-write' } as const;
        vi.mocked(lastTreeService!.listDirectoryExact).mockResolvedValueOnce([
          { name: 'node_modules', type: 'dir', size: 0, mtimeMs: 0, provenance: dependencyProvenance },
          { name: 'src', type: 'dir', size: 0, mtimeMs: 0, provenance: projectProvenance },
        ]);

        await expect(fileSystem.readdir('')).resolves.toEqual([
          {
            name: 'node_modules',
            type: 'dir',
            size: 0,
            provenance: dependencyProvenance,
            traverseOnImplicitSearch: false,
          },
          { name: 'src', type: 'dir', size: 0, provenance: projectProvenance },
        ]);
      });

      it('should await whenServicesReady before listing directory entries', async () => {
        vi.mocked(lastTreeService!.listDirectory).mockResolvedValueOnce([
          textDirectoryEntry('a.txt', 'src/a.txt', { size: 1, mtimeMs: 1 }),
        ]);
        let resolveReady!: (value: { treeService: MockTreeService }) => void;
        mockFm.whenServicesReady.mockImplementation(async () => {
          return new Promise<{ treeService: MockTreeService }>((resolve) => {
            resolveReady = resolve;
          });
        });

        const pending = fileSystem.readdir('src');
        expect(mockFm.whenServicesReady).toHaveBeenCalledOnce();
        resolveReady({ treeService: lastTreeService! });

        await expect(pending).resolves.toEqual([expect.objectContaining({ name: 'a.txt' })]);
      });

      it('should pass the canonical project root to listDirectory', async () => {
        vi.mocked(lastTreeService!.listDirectory).mockResolvedValueOnce([]);
        await fileSystem.readdir('');
        expect(lastTreeService!.listDirectory).toHaveBeenCalledWith('');
      });

      it('should traverse a root glob using only canonical project-relative paths', async () => {
        mockFm.stat.mockResolvedValue(textFileStat(120, 0, 4));
        const treeService = createMockTreeService();
        treeService.listDirectory.mockImplementation(async (path) => {
          if (path === '') {
            return [{ name: 'checks', path: 'checks', isFolder: true, size: 0, mtimeMs: 0 }];
          }
          if (path === 'checks') {
            return [
              textDirectoryEntry('existing.geospec.ts', 'checks/existing.geospec.ts', {
                size: 120,
                mtimeMs: 0,
                lineCount: 4,
              }),
            ];
          }
          throw new Error(`Unexpected non-canonical project path: ${path}`);
        });
        const browserFileSystem = buildDeps({ fileManager: mockFm, treeService }).fileSystem;

        const result = await actualChatRpc.handleGlobSearch(
          { pattern: '**/*.geospec.ts', path: '' },
          browserFileSystem,
        );

        expect(result).toEqual({
          success: true,
          files: ['checks/existing.geospec.ts'],
          entries: [
            {
              path: 'checks/existing.geospec.ts',
              isDirectory: false,
              size: 120,
              contentKind: 'text',
              lineCount: 4,
            },
          ],
          totalFiles: 1,
        });
      });

      it('should reject when whenServicesReady rejects', async () => {
        mockFm.whenServicesReady.mockRejectedValue(new Error('File manager initialization failed'));
        await expect(fileSystem.readdir('any')).rejects.toThrow('File manager initialization failed');
      });
    });

    // ----- exists -----

    describe('exists', () => {
      it('should return true when path exists in fileTree', async () => {
        fileTree.set('main.scad', createFileEntry({ path: 'main.scad', name: 'main.scad', type: 'file' }));

        expect(await fileSystem.exists('main.scad')).toBe(true);
      });

      it('should return false when path does not exist', async () => {
        expect(await fileSystem.exists('missing.txt')).toBe(false);
      });

      it('should reject when whenServicesReady rejects', async () => {
        mockFm.whenServicesReady.mockRejectedValue(new Error('File manager initialization failed'));
        await expect(fileSystem.exists('any')).rejects.toThrow('File manager initialization failed');
      });
    });

    describe('appendFile', () => {
      it('should create a missing file after FileNotFoundError', async () => {
        mockFm.readFile.mockRejectedValue(new FileNotFoundError('missing', { path: 'events.jsonl' }));

        await fileSystem.appendFile('events.jsonl', '{"event":"test"}\n');

        const [path, data, options] = getWriteCall(mockFm);
        expect(path).toBe('events.jsonl');
        expect(new TextDecoder().decode(data)).toBe('{"event":"test"}\n');
        expect(options).toEqual({ source: 'machine' });
      });

      it('should propagate non-ENOENT read failures without writing', async () => {
        const readError = Object.assign(new Error('storage offline'), { code: 'EIO' });
        mockFm.readFile.mockRejectedValue(readError);

        await expect(fileSystem.appendFile('events.jsonl', 'ignored')).rejects.toBe(readError);
        expect(mockFm.writeFile).not.toHaveBeenCalled();
      });
    });

    describe('editFile', () => {
      it.each(['ENOENT', 'EIO'])(
        'retains reviewed CAS conflict rather than reading a missing/refused path (%s)',
        async (code) => {
          const original = new Uint8Array(new TextEncoder().encode('cube();\n'));
          mockFm.readFile.mockResolvedValue(original);
          mockFm.stat.mockResolvedValue(textFileStat(original.byteLength));
          let readsAtConflict = 0;
          mockFm.workbenchFiles.writeFileChecked.mockImplementation(async () => {
            readsAtConflict = mockFm.readFile.mock.calls.length;
            mockFm.readFile.mockRejectedValue(Object.assign(new Error('read refused after conflict'), { code }));
            return { status: 'conflict', conflicts: [{ path: '/projects/proj-test/main.scad', actual: null }] };
          });
          const refusal = await actualChatRpc.handleEditFile(
            {
              targetFile: 'main.scad',
              oldString: 'cube();',
              newString: 'sphere();',
              expectedDigest: `sha256:${createHash('sha256').update(original).digest('hex')}`,
            },
            fileSystem,
          );
          expect(refusal).toMatchObject({ success: false, errorCode: 'EDIT_CONFLICT' });
          expect(refusal).not.toHaveProperty('retryable');
          expect(mockFm.workbenchFiles.writeFileChecked).toHaveBeenCalledTimes(1);
          expect(mockFm.readFile).toHaveBeenCalledTimes(readsAtConflict);
          expect(mockFm.writeFile).not.toHaveBeenCalled();
        },
      );
      it('uses the rooted owning checked write for reviewed no-op, never the ordinary write fallback', async () => {
        const original = new Uint8Array(new TextEncoder().encode('cube();\r\n'));
        mockFm.readFile.mockResolvedValue(original);
        mockFm.stat.mockResolvedValue(textFileStat(original.byteLength));
        mockFm.workbenchFiles.writeFileChecked.mockResolvedValue({ status: 'unchanged', content: original });
        const input = {
          targetFile: 'main.scad',
          oldString: 'cube();',
          newString: 'cube();',
          expectedDigest: `sha256:${createHash('sha256').update(original).digest('hex')}`,
        };
        await expect(actualChatRpc.handleEditFile(input, fileSystem)).resolves.toMatchObject({
          success: true,
          revision: { digest: input.expectedDigest },
        });
        expect(mockFm.workbenchFiles.writeFileChecked).toHaveBeenCalledExactlyOnceWith({
          path: '/projects/proj-test/main.scad',
          data: original,
          preconditions: [{ path: '/projects/proj-test/main.scad', expected: original }],
        });
        expect(mockFm.writeFile).not.toHaveBeenCalled();
        mockFm.workbenchFiles.writeFileChecked.mockRejectedValue(
          Object.assign(new Error('unsupported'), { code: 'CHECKED_WRITE_UNSUPPORTED' }),
        );
        const unsupported = await actualChatRpc.handleEditFile(input, fileSystem);
        expect(unsupported).toMatchObject({
          success: false,
          errorCode: 'IO_ERROR',
        });
        expect(unsupported).not.toHaveProperty('retryable');
        expect(mockFm.writeFile).not.toHaveBeenCalled();
      });

      it('refuses reviewed drift and false committed bytes without rebase or ordinary writes', async () => {
        const original = new Uint8Array(new TextEncoder().encode('cube();\n'));
        const changed = new Uint8Array(new TextEncoder().encode('// person\ncube();\n'));
        const input = {
          targetFile: 'main.scad',
          oldString: 'cube();',
          newString: 'sphere();',
          expectedDigest: `sha256:${createHash('sha256').update(original).digest('hex')}`,
        };
        mockFm.stat.mockResolvedValue(textFileStat(original.byteLength));
        mockFm.readFile.mockResolvedValue(changed);
        const drift = await actualChatRpc.handleEditFile(input, fileSystem);
        expect(drift).toMatchObject({
          success: false,
          errorCode: 'EDIT_CONFLICT',
        });
        expect(drift).not.toHaveProperty('retryable');
        expect(mockFm.workbenchFiles.writeFileChecked).not.toHaveBeenCalled();
        mockFm.readFile.mockResolvedValue(original);
        mockFm.workbenchFiles.writeFileChecked.mockResolvedValue({
          status: 'conflict',
          conflicts: [{ path: '/projects/proj-test/main.scad', actual: changed }],
        });
        const conflict = await actualChatRpc.handleEditFile(input, fileSystem);
        expect(conflict).toMatchObject({
          success: false,
          errorCode: 'EDIT_CONFLICT',
        });
        expect(conflict).not.toHaveProperty('retryable');
        expect(mockFm.workbenchFiles.writeFileChecked).toHaveBeenCalledTimes(1);
        mockFm.workbenchFiles.writeFileChecked.mockResolvedValue({ status: 'applied', content: changed });
        const unproved = await actualChatRpc.handleEditFile(input, fileSystem);
        expect(unproved).toMatchObject({
          success: false,
          errorCode: 'WRITE_VERIFICATION_FAILED',
        });
        expect(unproved).not.toHaveProperty('retryable');
        expect(mockFm.workbenchFiles.writeFileChecked).toHaveBeenCalledTimes(2);
        expect(mockFm.writeFile).not.toHaveBeenCalled();
      });
      it('writes no bytes and returns AMBIGUOUS_MATCH when oldString occurs twice', async () => {
        mockFm.readFile.mockResolvedValue(new TextEncoder().encode('cube();\ncube();\n'));

        const result = await actualChatRpc.handleEditFile(
          { targetFile: 'main.scad', oldString: 'cube();', newString: 'sphere();' },
          fileSystem,
        );

        expect(result).toMatchObject({ success: false, errorCode: 'AMBIGUOUS_MATCH' });
        expect(mockFm.writeFile).not.toHaveBeenCalled();
      });

      it('compares exact bytes, replans one stale edit, and verifies the committed bytes', async () => {
        let current = new Uint8Array(new TextEncoder().encode('cube();\n'));
        let reads = 0;
        mockFm.readFile.mockImplementation(async () => {
          reads += 1;
          if (reads === 2) {
            current = new Uint8Array(new TextEncoder().encode('// external\ncube();\n'));
          }
          return new Uint8Array(current);
        });
        mockFm.writeFile.mockImplementation(async (_path, data) => {
          current = new Uint8Array(data);
        });
        mockFm.stat.mockImplementation(async () => textFileStat(current.byteLength));

        const result = await actualChatRpc.handleEditFile(
          { targetFile: 'main.scad', oldString: 'cube();', newString: 'sphere();' },
          fileSystem,
        );

        expect(result).toMatchObject({
          success: true,
          occurrences: 1,
          staleRecovered: true,
        });
        expect(new TextDecoder().decode(current)).toBe('// external\nsphere();\n');
        expect(mockFm.writeFile).toHaveBeenCalledOnce();
        expect(reads).toBe(4);
      });

      it('preserves both concurrent edits across adapters sharing one filesystem authority', async () => {
        let current = new Uint8Array(new TextEncoder().encode('alpha = 1;\nbeta = 1;\n'));
        mockFm.readFile.mockImplementation(async () => {
          await Promise.resolve();
          return new Uint8Array(current);
        });
        mockFm.writeFile.mockImplementation(async (_path, data) => {
          const replacement = new Uint8Array(data);
          await Promise.resolve();
          current = replacement;
        });
        mockFm.stat.mockImplementation(async () => textFileStat(current.byteLength));

        const treeService = createMockTreeService();
        mockFm.whenServicesReady.mockResolvedValue({ treeService });
        createRpcHandlers({
          chatId: testChatId('chat_concurrent_edit_a'),
          routeKey: 'wc_rpcledgercopy',
          fileManager: mockFm as RpcHandlerDependencies['fileManager'],
        });
        const firstAdapter = capturedDeps!.fileSystem;
        createRpcHandlers({
          chatId: testChatId('chat_concurrent_edit_b'),
          routeKey: 'wc_rpcledgercopy',
          fileManager: mockFm as RpcHandlerDependencies['fileManager'],
        });
        const secondAdapter = capturedDeps!.fileSystem;

        const [first, second] = await Promise.all([
          firstAdapter.editFile({ targetFile: 'main.ts', oldString: 'alpha = 1;', newString: 'alpha = 2;' }),
          secondAdapter.editFile({ targetFile: 'main.ts', oldString: 'beta = 1;', newString: 'beta = 2;' }),
        ]);

        /* Each edit holds the path's claim from read to commit, so the second reads the first's bytes: no re-plan. */
        expect([first.staleRecovered, second.staleRecovered].filter(Boolean)).toHaveLength(0);
        expect(new TextDecoder().decode(current)).toBe('alpha = 2;\nbeta = 2;\n');
      });

      /* Parallel tool calls blueprint WP-1 (d): the same shape as the provider adapter. Five edits started together
       * lost three when only the commit was queued. */
      it('commits every non-overlapping edit to one file when all start together', async () => {
        const regions = ['roof', 'window', 'door', 'walls', 'bay'];
        const original = regions.map((name) => `const ${name} = 1;\n`).join('\n');
        let current = new Uint8Array(new TextEncoder().encode(original));
        mockFm.readFile.mockImplementation(async () => {
          await Promise.resolve();
          return new Uint8Array(current);
        });
        mockFm.writeFile.mockImplementation(async (_path, data) => {
          const replacement = new Uint8Array(data);
          await Promise.resolve();
          current = replacement;
        });
        mockFm.stat.mockImplementation(async () => textFileStat(current.byteLength));
        mockFm.whenServicesReady.mockResolvedValue({ treeService: createMockTreeService() });
        createRpcHandlers({
          chatId: testChatId('chat_parallel_edits'),
          routeKey: 'wc_rpcledgercopy',
          fileManager: mockFm as RpcHandlerDependencies['fileManager'],
        });
        const adapter = capturedDeps!.fileSystem;

        const settled = await Promise.allSettled(
          regions.map(async (name) =>
            adapter.editFile({
              targetFile: 'main.ts',
              oldString: `const ${name} = 1;`,
              newString: `const ${name} = 2;`,
            }),
          ),
        );

        expect(settled.map((outcome) => outcome.status)).toStrictEqual(regions.map(() => 'fulfilled'));
        expect(new TextDecoder().decode(current)).toBe(original.replaceAll('= 1;', '= 2;'));
      });
    });
  });

  // ===============================================================
  // createBrowserGeoSpecClient
  // ===============================================================

  describe('createBrowserGeoSpecClient', () => {
    it('should delegate GeoSpec execution to the configured worker client without preview actor renders', async () => {
      const runTests = vi.fn().mockResolvedValue({
        success: true,
        failures: [],
        passes: [
          {
            id: 'main.geospec.ts:main parameter tests > should render the explicit width',
            requirement: 'main parameter tests > should render the explicit width',
            targetFile: 'main.geospec.ts',
          },
        ],
        passed: 1,
        total: 1,
      });
      const createGeoSpecClient = vi.fn(() => ({ runTests }));
      const projectRef = createMockProjectRef();

      const deps = buildDeps({
        projectRef,
        createGeoSpecClient,
      });

      const args = {};
      const result = await deps.geospec!.runTests(args);

      expect(result).toEqual(
        expect.objectContaining({
          success: true,
          failures: [],
          passed: 1,
          total: 1,
        }),
      );
      if (result.success) {
        expect(result.passes[0]).toEqual(
          expect.objectContaining({
            requirement: 'main parameter tests > should render the explicit width',
            targetFile: 'main.geospec.ts',
          }),
        );
      }
      expect(mockWaitFor).not.toHaveBeenCalled();
      expect(createGeoSpecClient).toHaveBeenCalledTimes(1);
      expect(runTests).toHaveBeenCalledWith(args);
    });

    it('should forward GeoSpec file and test-name filters to the worker client', async () => {
      const runTests = vi.fn().mockResolvedValue({
        success: true,
        failures: [],
        passes: [
          {
            id: 'main.geospec.ts:filtered geometry > should measure width',
            requirement: 'filtered geometry > should measure width',
            targetFile: 'main.geospec.ts',
          },
        ],
        passed: 1,
        total: 1,
      });
      const createGeoSpecClient = vi.fn(() => ({ runTests }));
      const projectRef = createMockProjectRef();

      const deps = buildDeps({
        projectRef,
        createGeoSpecClient,
      });

      const args = {
        files: ['main.geospec.ts'],
        include: ['**/*.geospec.ts'],
        exclude: ['**/*.slow.geospec.ts'],
        testNamePattern: 'width$',
        testTimeout: 5000,
      };
      const result = await deps.geospec!.runTests(args);

      expect(result).toEqual(
        expect.objectContaining({
          success: true,
          failures: [],
          passed: 1,
          total: 1,
        }),
      );
      if (result.success) {
        expect(result.passes).toEqual([
          expect.objectContaining({
            requirement: 'filtered geometry > should measure width',
            targetFile: 'main.geospec.ts',
          }),
        ]);
      }
      expect(mockWaitFor).not.toHaveBeenCalled();
      expect(createGeoSpecClient).toHaveBeenCalledTimes(1);
      expect(runTests).toHaveBeenCalledWith(args);
    });

    it('should return a structured failure when the worker client is not configured', async () => {
      const deps = buildDeps();

      const result = await deps.geospec!.runTests({});

      expect(result).toEqual({
        success: false,
        errorCode: 'UNKNOWN',
        message: 'GeoSpec browser worker runner is not configured.',
      });
      expect(mockWaitFor).not.toHaveBeenCalled();
    });
  });

  // ===============================================================
  // createBrowserGraphicsClient
  // ===============================================================

  describe('createBrowserGraphicsClient', () => {
    describe('exportModel', () => {
      const readyEvaluation = {
        success: true,
        id: 'evaluation-1',
        transient: false,
        issues: [],
        views: [{ id: 'model', title: 'Model', mimeType: 'model/gltf-binary' }],
        exports: [{ id: 'step', title: 'STEP', mimeType: 'application/step', extension: 'step' }],
      };
      const settled = (
        document: { export: ReturnType<typeof vi.fn> } | undefined,
        evaluation: unknown = readyEvaluation,
      ) => ({
        value: 'idle',
        context: {
          entryPath: 'main.scad',
          document,
          evaluation,
          latestRenderingOutcome: 'success',
          kernelIssues: new Map<string, unknown[]>(),
        },
        hasTag: () => false,
      });

      it('returns the ordered document export with identity and source provenance', async () => {
        const stepBytes = new Uint8Array([0x53, 0x54, 0x45, 0x50]);
        const sourceRevision = { entry: 'main.scad', files: { 'main.scad': `sha256:${'a'.repeat(64)}` } };
        const document = {
          export: vi.fn().mockResolvedValue({
            success: true,
            exportId: 'step',
            files: [
              { bytes: stepBytes, name: 'mesh.step', mimeType: 'application/step' },
              { bytes: new Uint8Array([1]), name: 'mesh.step.meta', mimeType: 'text/plain' },
            ],
            sourceRevision,
            issues: [],
          }),
        };
        const cadUnit = createMockCadUnit({ entryPath: 'main.scad' });
        const projectRef = createMockProjectRef({ geometryUnits: new Map([['main.scad', cadUnit]]) });
        mockWaitFor.mockResolvedValue(settled(document));

        const result = await buildDeps({ projectRef }).graphics!.exportModel({
          targetFile: 'main.scad',
          to: 'step',
          options: { tolerance: 0.1 },
        });

        expect(document.export).toHaveBeenCalledExactlyOnceWith('step', {
          options: { tolerance: 0.1 },
          signal: undefined,
        });
        expect(result).toEqual({
          success: true,
          exportId: 'step',
          files: [
            { bytes: stepBytes, name: 'mesh.step', mimeType: 'application/step' },
            { bytes: new Uint8Array([1]), name: 'mesh.step.meta', mimeType: 'text/plain' },
          ],
          sourceRevision,
          issues: [],
        });
      });

      it('returns UNKNOWN before a document is connected', async () => {
        const cadUnit = createMockCadUnit({ entryPath: 'main.scad' });
        const projectRef = createMockProjectRef({ geometryUnits: new Map([['main.scad', cadUnit]]) });
        mockWaitFor.mockResolvedValue(settled(undefined));

        const result = await buildDeps({ projectRef }).graphics!.exportModel({ targetFile: 'main.scad', to: 'stl' });

        expect(result).toEqual({
          success: false,
          errorCode: 'UNKNOWN',
          message: 'Runtime client not connected for main.scad',
        });
      });

      it('maps failed document export issues into an RPC failure', async () => {
        const document = {
          export: vi.fn().mockResolvedValue({
            success: false,
            issues: [{ severity: 'error', message: 'No exporters match', code: 'KERNEL_CAPABILITY_MISSING' }],
          }),
        };
        const cadUnit = createMockCadUnit({ entryPath: 'main.scad' });
        const projectRef = createMockProjectRef({ geometryUnits: new Map([['main.scad', cadUnit]]) });
        mockWaitFor.mockResolvedValue(settled(document));

        const result = await buildDeps({ projectRef }).graphics!.exportModel({ targetFile: 'main.scad', to: 'stl' });

        expect(result).toEqual({ success: false, errorCode: 'UNKNOWN', message: 'No exporters match' });
      });

      it('does not export a retained prior rendering after the current evaluation fails', async () => {
        const document = { export: vi.fn() };
        const issues = [{ message: 'radius must be positive', code: 'RUNTIME', type: 'runtime', severity: 'error' }];
        const cadUnit = createMockCadUnit({ entryPath: 'main.scad' });
        const projectRef = createMockProjectRef({ geometryUnits: new Map([['main.scad', cadUnit]]) });
        mockWaitFor.mockResolvedValue(
          settled(document, {
            success: false,
            id: 'evaluation-2',
            transient: false,
            issues,
          }),
        );

        const result = await buildDeps({ projectRef }).graphics!.exportModel({ targetFile: 'main.scad', to: 'stl' });

        expect(result).toEqual({ success: false, errorCode: 'UNKNOWN', message: 'radius must be positive' });
        expect(document.export).not.toHaveBeenCalled();
      });

      it('exports from a successful evaluation even if its default view failed', async () => {
        const document = {
          export: vi.fn().mockResolvedValue({
            success: true,
            exportId: 'step',
            files: [{ bytes: new Uint8Array([1]), name: 'mesh.step', mimeType: 'application/step' }],
            issues: [],
          }),
        };
        const cadUnit = createMockCadUnit({ entryPath: 'main.scad' });
        const projectRef = createMockProjectRef({ geometryUnits: new Map([['main.scad', cadUnit]]) });
        mockWaitFor.mockResolvedValue({
          ...settled(document),
          context: { ...settled(document).context, latestRenderingOutcome: 'failure' },
        });

        const result = await buildDeps({ projectRef }).graphics!.exportModel({ targetFile: 'main.scad', to: 'step' });

        expect(result).toMatchObject({ success: true, exportId: 'step' });
        expect(document.export).toHaveBeenCalledOnce();
      });

      it('uses connection-issue precedence when the evaluation is unavailable', async () => {
        const document = { export: vi.fn() };
        const cadUnit = createMockCadUnit({ entryPath: 'main.scad' });
        const projectRef = createMockProjectRef({ geometryUnits: new Map([['main.scad', cadUnit]]) });
        mockWaitFor.mockResolvedValue({
          ...settled(document, undefined),
          context: {
            ...settled(document).context,
            evaluation: undefined,
            latestRenderingOutcome: 'failure',
            kernelIssues: new Map([
              [
                '__connection__',
                [
                  { message: 'native host unavailable', code: 'RUNTIME', type: 'runtime', severity: 'error' },
                  { message: 'retry placement', code: 'RUNTIME', type: 'runtime', severity: 'error' },
                ],
              ],
            ]),
          },
        });

        const result = await buildDeps({ projectRef }).graphics!.exportModel({ targetFile: 'main.scad', to: 'stl' });

        expect(result).toEqual({
          success: false,
          errorCode: 'UNKNOWN',
          message: 'native host unavailable; retry placement',
        });
        expect(document.export).not.toHaveBeenCalled();
      });

      it('uses a deterministic failure when the evaluation has no issues', async () => {
        const document = { export: vi.fn() };
        const cadUnit = createMockCadUnit({ entryPath: 'main.scad' });
        const projectRef = createMockProjectRef({ geometryUnits: new Map([['main.scad', cadUnit]]) });
        mockWaitFor.mockResolvedValue(
          settled(document, { success: false, id: 'evaluation-2', transient: false, issues: [] }),
        );

        const result = await buildDeps({ projectRef }).graphics!.exportModel({ targetFile: 'main.scad', to: 'stl' });

        expect(result).toEqual({
          success: false,
          errorCode: 'UNKNOWN',
          message: 'Model evaluation failed for main.scad',
        });
        expect(document.export).not.toHaveBeenCalled();
      });
    });

    describe('headless image capture', () => {
      it('should omit image capability when the shared service is unavailable', () => {
        const deps = buildDeps();
        expect(deps.images).toBeUndefined();
      });

      it('should preserve the nested non-main unit source for a deterministic isometric image', async () => {
        const entryPath = 'src/pen.ts';
        const cadUnit = createMockCadUnit({ entryPath, parameters: { width: 42 }, rendering: gltfRendering });
        const projectRef = createMockProjectRef({ geometryUnits: new Map([['src/pen.ts', cadUnit]]) });
        mockWaitFor.mockResolvedValue(cadUnit.getSnapshot());
        const exportImage = vi
          .fn<NonNullable<RpcHandlerDependencies['headlessImageService']>['export']>()
          .mockResolvedValue([{ name: 'render.webp', mimeType: 'image/webp', bytes: captureWebp() }]);
        const fileManager = createMockFileManager();
        const deps = buildDeps({ projectRef, fileManager, headlessImageService: { export: exportImage } });

        const result = await deps.images!.captureImages({ angles: ['isometric'], targetFile: 'src/pen.ts' });

        expect(result).toEqual({
          success: true,
          images: [{ view: 'isometric', dataUrl: captureDataUrl(), cardPicture: { dataUrl: captureDataUrl() } }],
        });
        // The capture, then its card picture: a second job on the same GLB in the card look.
        expect(exportImage).toHaveBeenCalledTimes(2);
        expect(exportImage.mock.calls[1]![0]).toMatchObject({
          kind: 'capture',
          identity: 'capture:src/pen.ts:geometry-hash:agent:isometric:card',
          content: gltfRendering.artifact.content,
          exportOptions: { mode: 'single', width: 800, height: 600, axes: false, scaleBar: false },
        });
        const job = exportImage.mock.calls[0]![0];
        if (job.sourceFormat !== 'glb' || job.kind !== 'capture') {
          throw new Error('Expected a GLB capture job');
        }
        expect(job).toMatchObject({
          kind: 'capture',
          identity: 'capture:src/pen.ts:geometry-hash:agent:isometric',
          sourceFormat: 'glb',
          format: 'webp',
          sourcePath: entryPath,
          content: gltfRendering.artifact.content,
          exportOptions: {
            mode: 'single',
            width: 1600,
            height: 1600,
            ...buildViewerCaptureImageOptions({ width: 1600, height: 1600, colorScheme: 'light' }),
            background: '#242424',
            camera: {
              framing: 'bounds',
              direction: [0.6123724357, -0.6123724357, 0.5],
              up: [0, 0, 1],
              margin: 0.1,
              projection: { kind: 'perspective', verticalFieldOfView: 45 },
            },
            label: 'Isometric',
            axes: true,
            scaleBar: true,
            quality: 1,
          },
        });
      });

      /** Capture `src/pen.ts` for the agent from a viewer that shows it with Section on and `cuts` committed. */
      const captureWithCuts = async (cuts: readonly SectionCut[]) => {
        const entryPath = 'src/pen.ts';
        const cadUnit = createMockCadUnit({ entryPath, rendering: presentationGltfRendering });
        const modelRef = {
          getSnapshot: () => ({
            context: {
              unitsById: {
                'file:src/pen.ts': {
                  hiddenComponentIds: ['component:node-0'],
                  isolatedComponentIds: [],
                },
              },
            },
          }),
        };
        const graphicsRef = {
          getSnapshot: () => ({
            context: {
              enableSurfaces: false,
              enableLines: true,
              isSectionViewActive: true,
              committedSectionCuts: cuts,
              modelInteractionUnitId: 'file:src/pen.ts',
              modelInteractionRef: modelRef,
              kinematicsRef: { getSnapshot: () => ({ context: { unitsById: {} } }) },
              fieldClockRef: { getSnapshot: () => ({ value: 'stopped', context: { played: 0, speed: 1 } }) },
            },
          }),
        };
        const projectRef = createMockProjectRef({
          geometryUnits: new Map([[entryPath, cadUnit]]),
          viewGraphics: new Map([['view', graphicsRef]]),
        });
        mockWaitFor.mockResolvedValue(cadUnit.getSnapshot());
        const exportImage = vi
          .fn<NonNullable<RpcHandlerDependencies['headlessImageService']>['export']>()
          .mockResolvedValue([{ name: 'render.webp', mimeType: 'image/webp', bytes: captureWebp() }]);
        const deps = buildDeps({ projectRef, headlessImageService: { export: exportImage } });
        const result = await deps.images!.captureImages({ angles: ['isometric'], targetFile: entryPath });
        return { result, job: exportImage.mock.calls[0]![0] };
      };

      it('should reuse matching viewer presentation state for agent capture', async () => {
        const { result, job } = await captureWithCuts([
          { id: 'yz', kind: 'plane', plane: 'yz', offset: 1, isFlipped: true },
        ]);

        expect(result).toMatchObject({ success: true });
        // The images show every cut, so the agent is told nothing more.
        expect(result).not.toHaveProperty('message');
        expect(job).toMatchObject({
          exportOptions: {
            surfaces: false,
            visiblePrimitives: [{ nodeIndex: 1, meshIndex: 1, primitiveIndex: 0 }],
            sections: {
              planes: [{ point: [1, 0, 0], normal: [1, 0, 0] }],
              clipSurfaces: true,
              clipLines: true,
            },
          },
        });
      });

      it('should tell the agent in one line when the images leave a section cut out', async () => {
        const { result } = await captureWithCuts([
          { id: 'cutaway', kind: 'revolution', axis: 'z', origin: [0, 0, 0], start: 0, sweep: 90 },
        ]);

        expect(result).toEqual({
          success: true,
          images: [{ view: 'isometric', dataUrl: captureDataUrl(), cardPicture: { dataUrl: captureDataUrl() } }],
          message: omittedSectionCutsNotice,
        });
      });

      it('should forward the exact settled source to all six orthographic views', async () => {
        const entryPath = 'pen.ts';
        const cadUnit = createMockCadUnit({ entryPath, rendering: gltfRendering });
        const projectRef = createMockProjectRef({ geometryUnits: new Map([['pen.ts', cadUnit]]) });
        mockWaitFor.mockResolvedValue(cadUnit.getSnapshot());
        const exportImage = vi
          .fn<NonNullable<RpcHandlerDependencies['headlessImageService']>['export']>()
          .mockResolvedValue(
            ['front', 'back', 'right', 'left', 'top', 'bottom'].map((view, index) => ({
              name: `render-${view}.webp`,
              mimeType: 'image/webp',
              bytes: captureWebp(index),
            })),
          );
        const fileManager = createMockFileManager();
        const deps = buildDeps({ projectRef, fileManager, headlessImageService: { export: exportImage } });

        const result = await deps.images!.captureImages({
          angles: ['front', 'back', 'right', 'left', 'top', 'bottom'],
          targetFile: 'pen.ts',
          includeEdges: false,
        });

        expect(result).toEqual({
          success: true,
          images: ['front', 'back', 'right', 'left', 'top', 'bottom'].map((view, index) => ({
            view,
            dataUrl: captureDataUrl(index),
            cardPicture: { dataUrl: captureDataUrl(index) },
          })),
        });
        expect(exportImage).toHaveBeenCalledTimes(2);
        expect(exportImage.mock.calls[1]![0]).toMatchObject({
          identity: 'capture:pen.ts:geometry-hash:agent:front,back,right,left,top,bottom:card',
          exportOptions: { mode: 'batch', width: 800, height: 600, lines: false },
        });
        expect(exportImage).toHaveBeenNthCalledWith(1, {
          kind: 'capture',
          identity: 'capture:pen.ts:geometry-hash:agent:front,back,right,left,top,bottom',
          sourceFormat: 'glb',
          geometryHash: 'geometry-hash',
          sourcePath: entryPath,
          content: gltfRendering.artifact.content,
          format: 'webp',
          exportOptions: {
            mode: 'batch',
            width: 1600,
            height: 1600,
            ...buildViewerCaptureImageOptions({ width: 1600, height: 1600, colorScheme: 'light' }),
            background: '#242424',
            axes: true,
            scaleBar: true,
            lines: false,
            world: { up: '+z', forward: '-y', unit: 'meter' },
            views: [
              {
                id: 'front',
                label: 'Front — View From −Y',
                camera: {
                  framing: 'bounds',
                  direction: [0, -1, 0],
                  up: [0, 0, 1],
                  margin: 0.1,
                  projection: { kind: 'orthographic' },
                },
              },
              {
                id: 'back',
                label: 'Back — View From +Y',
                camera: {
                  framing: 'bounds',
                  direction: [0, 1, 0],
                  up: [0, 0, 1],
                  margin: 0.1,
                  projection: { kind: 'orthographic' },
                },
              },
              {
                id: 'right',
                label: 'Right — View From +X',
                camera: {
                  framing: 'bounds',
                  direction: [1, 0, 0],
                  up: [0, 0, 1],
                  margin: 0.1,
                  projection: { kind: 'orthographic' },
                },
              },
              {
                id: 'left',
                label: 'Left — View From −X',
                camera: {
                  framing: 'bounds',
                  direction: [-1, 0, 0],
                  up: [0, 0, 1],
                  margin: 0.1,
                  projection: { kind: 'orthographic' },
                },
              },
              {
                id: 'top',
                label: 'Top — View From +Z',
                camera: {
                  framing: 'bounds',
                  direction: [0, 0, 1],
                  up: [0, 1, 0],
                  margin: 0.1,
                  projection: { kind: 'orthographic' },
                },
              },
              {
                id: 'bottom',
                label: 'Bottom — View From −Z',
                camera: {
                  framing: 'bounds',
                  direction: [0, 0, -1],
                  up: [0, 1, 0],
                  margin: 0.1,
                  projection: { kind: 'orthographic' },
                },
              },
            ],
            quality: 1,
          },
        });
        const batchOptions = exportImage.mock.calls[0]![0].exportOptions;
        expect(batchOptions).toHaveProperty('quality', 1);
        const requestedViews = (batchOptions as { readonly views: ReadonlyArray<Readonly<Record<string, unknown>>> })
          .views;
        for (const view of requestedViews) {
          expect(view).not.toHaveProperty('quality');
        }
      });

      it('should reject an incomplete batch atomically instead of returning partial images', async () => {
        const entryPath = 'pen.ts';
        const cadUnit = createMockCadUnit({ entryPath, rendering: gltfRendering });
        const projectRef = createMockProjectRef({ geometryUnits: new Map([['pen.ts', cadUnit]]) });
        mockWaitFor.mockResolvedValue(cadUnit.getSnapshot());
        const exportImage = vi
          .fn<NonNullable<RpcHandlerDependencies['headlessImageService']>['export']>()
          .mockResolvedValue([{ name: 'render-front.webp', mimeType: 'image/webp', bytes: new Uint8Array([1]) }]);
        const deps = buildDeps({ projectRef, headlessImageService: { export: exportImage } });

        const result = await deps.images!.captureImages({
          angles: ['front', 'back', 'right', 'left', 'top', 'bottom'],
          targetFile: 'pen.ts',
        });

        expect(result).toEqual({
          success: false,
          errorCode: 'IO_ERROR',
          message: 'Image capture expected 6 artifact(s), received 1',
        });
        expect(exportImage).toHaveBeenCalledOnce();
      });

      it('should reject artifacts that are not non-empty WebP regardless of their filenames', async () => {
        const cadUnit = createMockCadUnit({ entryPath: 'pen.ts', rendering: gltfRendering });
        const projectRef = createMockProjectRef({ geometryUnits: new Map([['pen.ts', cadUnit]]) });
        mockWaitFor.mockResolvedValue(cadUnit.getSnapshot());
        const exportImage = vi
          .fn<NonNullable<RpcHandlerDependencies['headlessImageService']>['export']>()
          .mockResolvedValue([{ name: 'render.webp', mimeType: 'image/webp', bytes: new Uint8Array() }]);
        const deps = buildDeps({ projectRef, headlessImageService: { export: exportImage } });

        expect(await deps.images!.captureImages({ angles: ['isometric'], targetFile: 'pen.ts' })).toEqual({
          success: false,
          errorCode: 'IO_ERROR',
          message: 'Image capture expected non-empty image/webp artifacts',
        });

        exportImage.mockResolvedValue([{ name: 'render.webp', mimeType: 'image/png', bytes: new Uint8Array([1]) }]);
        expect(await deps.images!.captureImages({ angles: ['isometric'], targetFile: 'pen.ts' })).toEqual({
          success: false,
          errorCode: 'IO_ERROR',
          message: 'Image capture expected non-empty image/webp artifacts',
        });
      });

      it('returns one truthful drawing PNG for any angles, with a note on angles other than the default', async () => {
        const rendering = {
          ...gltfRendering,
          view: 'drawing',
          artifact: {
            mimeType: 'image/svg+xml',
            content: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"></svg>',
          },
          hash: 'svg-hash',
        } satisfies Rendering;
        const cadUnit = createMockCadUnit({ entryPath: 'drawing.ts', rendering });
        const projectRef = createMockProjectRef({ geometryUnits: new Map([['drawing.ts', cadUnit]]) });
        mockWaitFor.mockResolvedValue(cadUnit.getSnapshot());
        const exportImage = vi
          .fn<NonNullable<RpcHandlerDependencies['headlessImageService']>['export']>()
          .mockResolvedValue([{ name: 'drawing.png', mimeType: 'image/png', bytes: capturePng() }]);
        const deps = buildDeps({ projectRef, headlessImageService: { export: exportImage } });

        await expect(deps.images!.captureImages({ angles: ['isometric'], targetFile: 'drawing.ts' })).resolves.toEqual({
          success: true,
          images: [
            { view: 'drawing', dataUrl: `data:image/png;base64,${Buffer.from(capturePng()).toString('base64')}` },
          ],
        });
        expect(exportImage).toHaveBeenCalledWith(
          expect.objectContaining({ sourceFormat: 'svg', content: rendering.artifact.content, format: 'png' }),
        );

        exportImage.mockClear();
        await expect(
          deps.images!.captureImages({
            angles: ['front', 'back', 'right', 'left', 'top', 'bottom'],
            targetFile: 'drawing.ts',
          }),
        ).resolves.toEqual({
          success: true,
          images: [
            { view: 'drawing', dataUrl: `data:image/png;base64,${Buffer.from(capturePng()).toString('base64')}` },
          ],
          message:
            'View drawing is a 2D drawing with one canonical view, so angles returned one image; camera angles apply to 3D views only.',
        });
        expect(exportImage).toHaveBeenCalledOnce();
      });

      it('rejects an unknown live artifact through the RPC adapter before image export', async () => {
        const cadUnit = createMockCadUnit({
          entryPath: 'live.ts',
          rendering: {
            ...gltfRendering,
            artifact: { mimeType: 'application/x-webrtc', content: new Uint8Array([1]) },
            hash: 'live-hash',
          },
        });
        const projectRef = createMockProjectRef({ geometryUnits: new Map([['live.ts', cadUnit]]) });
        mockWaitFor.mockResolvedValue(cadUnit.getSnapshot());
        const exportImage = vi.fn<NonNullable<RpcHandlerDependencies['headlessImageService']>['export']>();
        const deps = buildDeps({ projectRef, headlessImageService: { export: exportImage } });

        await expect(deps.images!.captureImages({ angles: ['isometric'], targetFile: 'live.ts' })).resolves.toEqual({
          success: false,
          errorCode: 'IO_ERROR',
          message: 'Unsupported CAD artifact: application/x-webrtc',
        });
        expect(exportImage).not.toHaveBeenCalled();
      });

      it('should return UNKNOWN without invoking the service when the settled unit has no entry path', async () => {
        const cadUnit = createMockCadUnit({ parameters: { width: 42 }, rendering: gltfRendering });
        const projectRef = createMockProjectRef({ geometryUnits: new Map([['pen.ts', cadUnit]]) });
        mockWaitFor.mockResolvedValue(cadUnit.getSnapshot());
        const exportImage = vi.fn<NonNullable<RpcHandlerDependencies['headlessImageService']>['export']>();
        const deps = buildDeps({ projectRef, headlessImageService: { export: exportImage } });

        const result = await deps.images!.captureImages({ angles: ['isometric'], targetFile: 'pen.ts' });

        expect(result).toEqual({
          success: false,
          errorCode: 'UNKNOWN',
          message: 'Settled geometry unit for pen.ts has no entry path',
        });
        expect(exportImage).not.toHaveBeenCalled();
      });
    });
  });

  // ===============================================================
  // createBrowserRuntimeClient
  // ===============================================================

  describe('createBrowserRuntimeClient', () => {
    describe('evaluateModel', () => {
      it('keeps a claim while a parked unit wakes and releases it after the fresh render', async () => {
        const cadUnit = createMockCadUnit({ value: 'idle' });
        const projectRef = createMockProjectRef({ geometryUnits: new Map([['parked.scad', cadUnit]]) });
        const fresh = Promise.withResolvers<ReturnType<typeof cadUnit.getSnapshot>>();
        mockWaitFor.mockReturnValue(fresh.promise);

        const pending = buildDeps({ projectRef }).kernelClient.evaluateModel({ targetFile: 'parked.scad' });
        await vi.waitFor(() => {
          expect(projectRef.send).toHaveBeenCalled();
        });
        const claim = projectRef.send.mock.calls[0]?.[0] as unknown as {
          type: string;
          claimId: string;
          entryPath: string;
          operationTimeout?: number;
        };
        expect(claim).toEqual({
          type: 'claimGeometryUnit',
          claimId: claim.claimId,
          entryPath: 'parked.scad',
          operationTimeout: undefined,
        });
        expect(typeof claim.claimId).toBe('string');
        expect(projectRef.send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'releaseGeometryUnit' }));

        fresh.resolve(cadUnit.getSnapshot());
        await expect(pending).resolves.toMatchObject({ success: true, status: 'ready' });
        expect(projectRef.send).toHaveBeenLastCalledWith({
          type: 'releaseGeometryUnit',
          claimId: claim.claimId,
        });
      });

      it('should return ready status when cad unit is idle with no errors', async () => {
        const cadUnit = createMockCadUnit({ value: 'idle' });
        const geometryUnits = new Map<string, unknown>([['main.scad', cadUnit]]);
        const projectRef = createMockProjectRef({ geometryUnits });
        mockWaitFor.mockResolvedValue(cadUnit.getSnapshot());

        const deps = buildDeps({ projectRef });
        const result = await deps.kernelClient.evaluateModel({ targetFile: 'main.scad' });

        expect(result).toMatchObject({
          success: true,
          status: 'ready',
          kernelIssues: [],
          views: ['model'],
          exports: { stl: 'stl' },
        });
      });

      it('reports current offers, revision, and requested option metadata', async () => {
        const cadUnit = createMockCadUnit({ entryPath: 'main.scad' });
        const sourceRevision = { entry: 'main.scad', files: { 'main.scad': `sha256:${'a'.repeat(64)}` } };
        const projectRef = createMockProjectRef({ geometryUnits: new Map([['main.scad', cadUnit]]) });
        mockWaitFor.mockResolvedValue({
          ...cadUnit.getSnapshot(),
          context: {
            ...cadUnit.getSnapshot().context,
            activeKernelId: 'replicad',
            kernelClient: { capabilities: { routes: [{ kernelId: 'replicad', targetFormat: 'step' }] } },
            lastProjection: { ...gltfRendering, sourceRevision },
            evaluation: {
              success: true,
              id: 'evaluation-1',
              transient: false,
              issues: [],
              views: [
                {
                  id: 'model',
                  title: 'Model',
                  mimeType: 'model/gltf-binary',
                  options: {
                    schema: { type: 'object', properties: { detail: { type: 'number' } } },
                    defaults: { detail: 2 },
                  },
                },
              ],
              exports: [{ id: 'native', title: 'Native', mimeType: 'application/step', extension: 'step' }],
            },
          },
        });

        const result = await buildDeps({ projectRef }).kernelClient.evaluateModel({
          targetFile: 'main.scad',
          includeCapabilities: true,
        });

        expect(result).toMatchObject({
          success: true,
          status: 'ready',
          sourceRevision,
          views: ['model'],
          exports: { native: 'step' },
          capabilities: {
            views: { model: { defaults: { detail: 2 } } },
            targets: ['native', 'step'],
          },
        });
      });

      /* E1: a unit this adapter spawns for an agent turn is seeded from the entry's durable record,
       * the same as one a viewer pane spawns. Nothing pushes the value in afterwards. */
      it('should seed a unit it spawns with the durable render timeout', async () => {
        const cadUnit = createMockCadUnit({ value: 'idle' });
        const geometryUnits = new Map<string, unknown>();
        const projectRef = createMockProjectRef({ geometryUnits });
        projectRef.send.mockImplementation(() => {
          geometryUnits.set('main.scad', cadUnit);
        });
        const fileManager = createMockFileManager();
        fileManager.readFile.mockImplementation(async (path) => {
          expect(path).toBe(workbenchPaths.entries);
          return new TextEncoder().encode(
            workbenchRecords.entries.serialize({ version: 1, entries: { 'main.scad': { renderTimeout: 30_000 } } }),
          );
        });
        mockWaitFor.mockResolvedValue(cadUnit.getSnapshot());

        const deps = buildDeps({ projectRef, fileManager });
        await deps.kernelClient.evaluateModel({ targetFile: 'main.scad' });

        const claim = projectRef.send.mock.calls[0]?.[0] as unknown as {
          type: string;
          claimId: string;
          entryPath: string;
          operationTimeout?: number;
        };
        expect(claim).toEqual({
          type: 'claimGeometryUnit',
          claimId: claim.claimId,
          entryPath: 'main.scad',
          operationTimeout: 30_000,
        });
        expect(typeof claim.claimId).toBe('string');
        expect(projectRef.send).toHaveBeenCalledWith({
          type: 'releaseGeometryUnit',
          claimId: claim.claimId,
        });
      });

      describe('render timeout lookup', () => {
        const evaluateWithEntries = async (entriesText: string, targetFile = 'main.scad') => {
          const geometryUnits = new Map<string, unknown>();
          const projectRef = createMockProjectRef({ geometryUnits });
          const fileManager = createMockFileManager();
          fileManager.readFile.mockResolvedValue(new TextEncoder().encode(entriesText));
          const result = await buildDeps({ projectRef, fileManager }).kernelClient.evaluateModel({ targetFile });
          return { result, projectRef };
        };

        /* A short-lived Tau wrote `operationTimeout`; the strict codec refuses it, and rendering
         * must not silently fall back to the default timeout. */
        it.each(['main.scad', 'sibling.scad'])(
          'should refuse to render %s with the path, reason and recovery when entries are invalid',
          async (targetFile) => {
            const stale = '{"version":1,"entries":{"main.scad":{"operationTimeout":5000}}}';
            const { result, projectRef } = await evaluateWithEntries(stale, targetFile);

            expect(result).toEqual({
              success: false,
              errorCode: 'UNKNOWN',
              message:
                '`.tau/workbench/entries.json` is not valid, so rendering stopped rather than assume a default render timeout. The person can review it from the project\'s Settings not applied action; do not rewrite it to work around this. The entries record is invalid: entries.main.scad: Unrecognized key: "operationTimeout"',
            });
            expect(projectRef.send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'claimGeometryUnit' }));
          },
        );

        it('should refuse to render with a distinct newer-format message when entries are newer', async () => {
          const { result, projectRef } = await evaluateWithEntries('{"version":2}');

          expect(result).toEqual({
            success: false,
            errorCode: 'UNKNOWN',
            message:
              '`.tau/workbench/entries.json` was written by a newer Tau, so rendering stopped rather than assume a default render timeout. Update Tau to use it; do not rewrite it to work around this.',
          });
          expect(projectRef.send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'claimGeometryUnit' }));
        });

        it('should propagate an entries read failure other than a missing file', async () => {
          const projectRef = createMockProjectRef({ geometryUnits: new Map<string, unknown>() });
          const fileManager = createMockFileManager();
          fileManager.readFile.mockRejectedValue(
            Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }),
          );

          const result = await buildDeps({ projectRef, fileManager }).kernelClient.evaluateModel({
            targetFile: 'main.scad',
          });

          expect(result).toEqual({ success: false, errorCode: 'UNKNOWN', message: 'EACCES: permission denied' });
          expect(projectRef.send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'claimGeometryUnit' }));
        });
      });

      it('should return error status when kernel issues contain errors', async () => {
        const issues = [{ message: 'Syntax error', type: 'compile', severity: 'error' }];
        const kernelIssues = new Map([['main.scad', issues]]);
        const cadUnit = createMockCadUnit({ value: 'idle', kernelIssues });
        const geometryUnits = new Map<string, unknown>([['main.scad', cadUnit]]);
        const projectRef = createMockProjectRef({ geometryUnits });
        mockWaitFor.mockResolvedValue({
          ...cadUnit.getSnapshot(),
          context: {
            ...cadUnit.getSnapshot().context,
            latestRenderingOutcome: 'failure',
            evaluation: { success: false, id: 'evaluation-2', transient: false, issues },
          },
        });

        const deps = buildDeps({ projectRef });
        const result = await deps.kernelClient.evaluateModel({ targetFile: 'main.scad' });

        expect(result).toMatchObject({
          success: true,
          status: 'error',
          kernelIssues: issues,
        });
      });

      it('should return error status when cad unit machine is in error state', async () => {
        const cadUnit = createMockCadUnit({ value: 'error' });
        const geometryUnits = new Map<string, unknown>([['main.scad', cadUnit]]);
        const projectRef = createMockProjectRef({ geometryUnits });
        mockWaitFor.mockResolvedValue({
          value: 'error',
          context: { kernelIssues: new Map<string, unknown[]>() },
        });

        const deps = buildDeps({ projectRef });
        const result = await deps.kernelClient.evaluateModel({ targetFile: 'main.scad' });

        expect(result).toEqual({
          success: true,
          status: 'error',
          kernelIssues: [],
        });
      });

      it('should return ready when warnings exist but no errors', async () => {
        const issues = [{ message: 'Deprecated API', type: 'runtime', severity: 'warning' }];
        const kernelIssues = new Map([['main.scad', issues]]);
        const cadUnit = createMockCadUnit({ value: 'idle', kernelIssues });
        const geometryUnits = new Map<string, unknown>([['main.scad', cadUnit]]);
        const projectRef = createMockProjectRef({ geometryUnits });
        mockWaitFor.mockResolvedValue(cadUnit.getSnapshot());

        const deps = buildDeps({ projectRef });
        const result = await deps.kernelClient.evaluateModel({ targetFile: 'main.scad' });

        expect(result).toMatchObject({
          success: true,
          status: 'ready',
          kernelIssues: issues,
        });
      });

      it('should claim a geometry unit when it does not exist', async () => {
        const cadUnit = createMockCadUnit({ value: 'idle' });
        const emptyUnits = new Map<string, unknown>();
        const projectRef = createMockProjectRef({ geometryUnits: emptyUnits });
        projectRef.send.mockImplementation((event: { type: string }) => {
          if (event.type === 'claimGeometryUnit') {
            emptyUnits.set('new-file.scad', cadUnit);
          }
        });
        mockWaitFor.mockResolvedValue({
          value: 'idle',
          context: { kernelIssues: new Map<string, unknown[]>() },
        });

        const deps = buildDeps({ projectRef });
        const result = await deps.kernelClient.evaluateModel({ targetFile: 'new-file.scad' });

        const claim = projectRef.send.mock.calls[0]?.[0] as unknown as {
          type: string;
          claimId: string;
          entryPath: string;
          operationTimeout?: number;
        };
        expect(claim).toEqual({
          type: 'claimGeometryUnit',
          claimId: claim.claimId,
          entryPath: 'new-file.scad',
          operationTimeout: undefined,
        });
        expect(typeof claim.claimId).toBe('string');
        expect(result.success).toBe(true);
      });

      it('should return error when geometry unit cannot be created', async () => {
        const projectRef = createMockProjectRef({ geometryUnits: new Map<string, unknown>() });

        const deps = buildDeps({ projectRef });
        const result = await deps.kernelClient.evaluateModel({ targetFile: 'impossible.scad' });

        expect(result).toEqual({
          success: false,
          errorCode: 'UNKNOWN',
          message: 'Failed to create geometry unit for impossible.scad',
        });
      });

      it('should return error when waitFor rejects', async () => {
        const cadUnit = createMockCadUnit();
        const geometryUnits = new Map<string, unknown>([['main.scad', cadUnit]]);
        const projectRef = createMockProjectRef({ geometryUnits });
        mockWaitFor.mockRejectedValue(new Error('Actor stopped'));

        const deps = buildDeps({ projectRef });
        const result = await deps.kernelClient.evaluateModel({ targetFile: 'main.scad' });

        expect(result).toEqual({
          success: false,
          errorCode: 'UNKNOWN',
          message: 'Actor stopped',
        });
      });

      describe('default view options', () => {
        const optionedUnit = (
          rendering: Rendering,
          views?: NonNullable<Parameters<typeof createMockCadUnit>[0]>['views'],
        ) => {
          const view = {
            rendering: vi.fn(async () => ({ superseded: false, rendering })),
            close: vi.fn(),
          };
          const document = { export: vi.fn(), view: vi.fn(() => view) };
          const cadUnit = createMockCadUnit({ value: 'idle', document, ...(views ? { views } : {}) });
          const projectRef = createMockProjectRef({ geometryUnits: new Map([['main.scad', cadUnit]]) });
          mockWaitFor.mockResolvedValue(cadUnit.getSnapshot());
          return { deps: buildDeps({ projectRef }), document, view };
        };

        it('renders the default view with the options evaluate_model was given and reports its mesh cost', async () => {
          const tessellation = { triangles: 96, vertices: 50, elapsed: 3 };
          const { deps, document, view } = optionedUnit({
            ...gltfRendering,
            artifact: { ...gltfRendering.artifact, tessellation },
          });

          const result = await deps.kernelClient.evaluateModel({
            targetFile: 'main.scad',
            options: { tessellation: 'low' },
          });

          expect(result).toEqual({
            success: true,
            status: 'ready',
            kernelIssues: [],
            views: ['model'],
            instances: {},
            exports: { stl: 'stl' },
            tessellation,
          });
          expect(document.view).toHaveBeenCalledExactlyOnceWith('model', { options: { tessellation: 'low' } });
          expect(view.close).toHaveBeenCalledOnce();
        });

        it('renders the mesh view, never a BRep table, when the kernel lists its table first (D24)', async () => {
          const { deps, document } = optionedUnit(gltfRendering, [
            { id: 'brep', title: 'BRep', mimeType: 'model/vnd.tau.brep-table' },
            { id: 'model', title: 'Model', mimeType: 'model/gltf-binary' },
          ]);

          await deps.kernelClient.evaluateModel({ targetFile: 'main.scad', options: { tessellation: 'low' } });

          expect(document.view).toHaveBeenCalledExactlyOnceWith('model', { options: { tessellation: 'low' } });
        });

        it('lists the default view first when the kernel lists its BRep table first', async () => {
          const { deps } = optionedUnit(gltfRendering, [
            { id: 'brep', title: 'BRep', mimeType: 'model/vnd.tau.brep-table' },
            { id: 'model', title: 'Model', mimeType: 'model/gltf-binary' },
          ]);

          const result = await deps.kernelClient.evaluateModel({
            targetFile: 'main.scad',
            options: { tessellation: 'low' },
          });

          expect(result).toMatchObject({ success: true, views: ['model', 'brep'] });
        });

        it("renders a field kernel's field, its default view, with the caller's options", async () => {
          const { deps, document } = optionedUnit(gltfRendering, [
            { id: 'field', title: 'Field', mimeType: 'model/vnd.tau.field+json' },
            { id: 'model', title: 'Model', mimeType: 'model/gltf-binary' },
          ]);

          await deps.kernelClient.evaluateModel({ targetFile: 'main.scad', options: { tessellation: 'low' } });

          expect(document.view).toHaveBeenCalledExactlyOnceWith('field', { options: { tessellation: 'low' } });
        });

        it('reads the settled viewer projection without rendering again when options are omitted', async () => {
          const { deps, document } = optionedUnit(gltfRendering);

          await expect(deps.kernelClient.evaluateModel({ targetFile: 'main.scad' })).resolves.toEqual({
            success: true,
            status: 'ready',
            kernelIssues: [],
            views: ['model'],
            instances: {},
            exports: { stl: 'stl' },
          });
          expect(document.view).not.toHaveBeenCalled();
        });

        it('refuses options the default view rejects with VALIDATION_ERROR', async () => {
          const { deps, view } = optionedUnit({
            success: false,
            requestId: runtimeRequestIdSchema.parse('request-2'),
            evaluationId: runtimeEvaluationIdSchema.parse('evaluation-1'),
            transient: false,
            issues: [
              {
                code: 'VIEW_OPTIONS_INVALID',
                message: 'model option tessellation: Invalid input',
                type: 'kernel',
                severity: 'error',
              },
            ],
          });

          await expect(
            deps.kernelClient.evaluateModel({ targetFile: 'main.scad', options: { tessellation: 'coarse' } }),
          ).resolves.toEqual({
            success: false,
            errorCode: 'VALIDATION_ERROR',
            message: 'model option tessellation: Invalid input',
          });
          expect(view.close).toHaveBeenCalledOnce();
        });
      });
    });
  });

  // ===============================================================
  // executeRpcCall + RPC ledger
  // ===============================================================

  describe('executeRpcCall ledger recording', () => {
    it('records successful side-effect RPC in the ledger', async () => {
      const out = {
        success: true,
        message: 'ok',
        diffStats: {
          linesAdded: 1,
          linesRemoved: 0,
          originalContent: '',
          modifiedContent: '// x',
        },
      };
      rpcDispatcherMocks.dispatch.mockResolvedValue(out);

      const mockFm = createMockFileManager();
      const ts = createMockTreeService();
      vi.mocked(mockFm.whenServicesReady).mockResolvedValue({ treeService: ts });

      const handlers = createRpcHandlers({
        chatId: testChatId('chat_ledger_ok'),
        routeKey: 'wc_rpcledgercopy',
        fileManager: mockFm as RpcHandlerDependencies['fileManager'],
        projectRef: createMockProjectRef() as unknown as RpcHandlerDependencies['projectRef'],
      });

      await handlers.executeRpcCall({
        rpcName: rpcName.createFile,
        args: { targetFile: 'a.scad', content: '// x' },
        toolCallId: 'tool_call_cf_1',
      } as RpcCallInput);

      expect(ledgerMocks.recordRpcOutcome).toHaveBeenCalledWith(
        { routeKey: 'wc_rpcledgercopy', chatId: 'chat_ledger_ok' },
        'tool_call_cf_1',
        {
          kind: 'success',
          output: out,
        },
      );
    });

    it('records failed side-effect RPC with valid code as-is before rethrowing', async () => {
      // T2.3: valid RpcClientErrorCode passes through unchanged.
      rpcDispatcherMocks.dispatch.mockRejectedValue(Object.assign(new Error('boom'), { code: 'IO_ERROR' }));

      const mockFm = createMockFileManager();
      const ts = createMockTreeService();
      vi.mocked(mockFm.whenServicesReady).mockResolvedValue({ treeService: ts });

      const handlers = createRpcHandlers({
        chatId: testChatId('chat_ledger_err'),
        routeKey: 'wc_rpcledgercopy',
        fileManager: mockFm as RpcHandlerDependencies['fileManager'],
        projectRef: createMockProjectRef() as unknown as RpcHandlerDependencies['projectRef'],
      });

      await expect(
        handlers.executeRpcCall({
          rpcName: rpcName.editFile,
          args: { targetFile: 'a.scad', oldString: 'a', newString: 'b' },
          toolCallId: 'tool_call_ef_1',
        } as RpcCallInput),
      ).rejects.toThrow('boom');

      expect(ledgerMocks.recordRpcOutcome).toHaveBeenCalledWith(
        { routeKey: 'wc_rpcledgercopy', chatId: 'chat_ledger_err' },
        'tool_call_ef_1',
        {
          kind: 'error',
          errorCode: 'IO_ERROR',
          message: 'boom',
        },
      );
    });

    it('collapses non-string error codes to UNKNOWN before recording', async () => {
      // T2.2: numeric `code` (not in the enum) collapses to UNKNOWN, never the
      // free-form string '42'. This is what protects downstream `errorText`
      // JSON consumers from receiving codes outside `rpcClientErrorCodeSchema`.
      rpcDispatcherMocks.dispatch.mockRejectedValue(Object.assign(new Error('numeric'), { code: 42 }));

      const mockFm = createMockFileManager();
      const ts = createMockTreeService();
      vi.mocked(mockFm.whenServicesReady).mockResolvedValue({ treeService: ts });

      const handlers = createRpcHandlers({
        chatId: testChatId('chat_ledger_numeric'),
        routeKey: 'wc_rpcledgercopy',
        fileManager: mockFm as RpcHandlerDependencies['fileManager'],
        projectRef: createMockProjectRef() as unknown as RpcHandlerDependencies['projectRef'],
      });

      await expect(
        handlers.executeRpcCall({
          rpcName: rpcName.createFile,
          args: { targetFile: 'x.scad', content: '//' },
          toolCallId: 'tool_call_num_1',
        } as RpcCallInput),
      ).rejects.toThrow('numeric');

      expect(ledgerMocks.recordRpcOutcome).toHaveBeenCalledWith(
        { routeKey: 'wc_rpcledgercopy', chatId: 'chat_ledger_numeric' },
        'tool_call_num_1',
        {
          kind: 'error',
          errorCode: 'UNKNOWN',
          message: 'numeric',
        },
      );
    });

    it('collapses missing error.code to UNKNOWN before recording', async () => {
      // T2.4: bare error with no `code` lands as UNKNOWN.
      rpcDispatcherMocks.dispatch.mockRejectedValue(new Error('plain'));

      const mockFm = createMockFileManager();
      const ts = createMockTreeService();
      vi.mocked(mockFm.whenServicesReady).mockResolvedValue({ treeService: ts });

      const handlers = createRpcHandlers({
        chatId: testChatId('chat_ledger_nocode'),
        routeKey: 'wc_rpcledgercopy',
        fileManager: mockFm as RpcHandlerDependencies['fileManager'],
        projectRef: createMockProjectRef() as unknown as RpcHandlerDependencies['projectRef'],
      });

      await expect(
        handlers.executeRpcCall({
          rpcName: rpcName.deleteFile,
          args: { targetFile: 'y.scad' },
          toolCallId: 'tool_call_plain_1',
        } as RpcCallInput),
      ).rejects.toThrow('plain');

      expect(ledgerMocks.recordRpcOutcome).toHaveBeenCalledWith(
        { routeKey: 'wc_rpcledgercopy', chatId: 'chat_ledger_nocode' },
        'tool_call_plain_1',
        {
          kind: 'error',
          errorCode: 'UNKNOWN',
          message: 'plain',
        },
      );
    });

    it('collapses unknown string error codes to UNKNOWN before recording', async () => {
      // T2.2 follow-on: a string code that is not a valid `RpcClientErrorCode`
      // member (e.g. an arbitrary infra error string) collapses to UNKNOWN
      // rather than being persisted verbatim.
      rpcDispatcherMocks.dispatch.mockRejectedValue(Object.assign(new Error('unknown-str'), { code: 'E_RPC' }));

      const mockFm = createMockFileManager();
      const ts = createMockTreeService();
      vi.mocked(mockFm.whenServicesReady).mockResolvedValue({ treeService: ts });

      const handlers = createRpcHandlers({
        chatId: testChatId('chat_ledger_strcode'),
        routeKey: 'wc_rpcledgercopy',
        fileManager: mockFm as RpcHandlerDependencies['fileManager'],
        projectRef: createMockProjectRef() as unknown as RpcHandlerDependencies['projectRef'],
      });

      await expect(
        handlers.executeRpcCall({
          rpcName: rpcName.appendFile,
          args: { targetFile: 'y.scad', content: '//' },
          toolCallId: 'tool_call_estr_1',
        } as RpcCallInput),
      ).rejects.toThrow('unknown-str');

      expect(ledgerMocks.recordRpcOutcome).toHaveBeenCalledWith(
        { routeKey: 'wc_rpcledgercopy', chatId: 'chat_ledger_strcode' },
        'tool_call_estr_1',
        {
          kind: 'error',
          errorCode: 'UNKNOWN',
          message: 'unknown-str',
        },
      );

      // Sanity: the canonical schema would have rejected this too.
      expect(rpcClientErrorCodeSchema.safeParse('E_RPC').success).toBe(false);
    });

    it('does not record read-only RPC outcomes', async () => {
      rpcDispatcherMocks.dispatch.mockResolvedValue({ content: 'x', totalLines: 1 });

      const mockFm = createMockFileManager();
      const ts = createMockTreeService();
      vi.mocked(mockFm.whenServicesReady).mockResolvedValue({ treeService: ts });

      const handlers = createRpcHandlers({
        chatId: testChatId('chat_ledger_readonly'),
        routeKey: 'wc_rpcledgercopy',
        fileManager: mockFm as RpcHandlerDependencies['fileManager'],
        projectRef: createMockProjectRef() as unknown as RpcHandlerDependencies['projectRef'],
      });

      await handlers.executeRpcCall({
        rpcName: rpcName.readFile,
        args: { targetFile: 'a.scad' },
        toolCallId: 'tool_call_rf_1',
      } as RpcCallInput);

      expect(ledgerMocks.recordRpcOutcome).not.toHaveBeenCalled();
    });
  });

  // ===============================================================
  // createRpcHandlers (factory)
  // ===============================================================

  describe('createRpcHandlers', () => {
    it('should always provide geometry operations independently of mounted viewers', () => {
      const deps = buildDeps();
      expect(deps.graphics).toBeDefined();
    });

    it('should return an object with executeRpcCall method', () => {
      const mockFm = createMockFileManager();
      const ts = createMockTreeService();
      vi.mocked(mockFm.whenServicesReady).mockResolvedValue({ treeService: ts });

      const handlers = createRpcHandlers({
        chatId: testChatId('chat_rpc_handlers_factory_test'),
        routeKey: 'wc_rpcledgercopy',
        fileManager: mockFm as RpcHandlerDependencies['fileManager'],
        projectRef: createMockProjectRef() as unknown as RpcHandlerDependencies['projectRef'],
      });

      expect(handlers).toHaveProperty('executeRpcCall');
      expect(typeof handlers.executeRpcCall).toBe('function');
    });
  });
});
