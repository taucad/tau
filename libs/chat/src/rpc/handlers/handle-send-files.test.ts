import { toolCallIdSchema } from '@taucad/project-core/chat-history-id';
import { describe, expect, it, vi } from 'vitest';
import type { RpcFileStat, RpcFileSystem, RpcGraphicsClient, RpcRenderOutcomeEvent } from '#rpc/rpc-dependencies.js';
import { rpcClientErrorCode, rpcSchemasRegistry } from '#schemas/rpc.schema.js';
import { rpcName } from '#constants/rpc.constants.js';
import { sendFilesOutputSchema } from '#schemas/tools/send-files.tool.schema.js';
import {
  handleSendFiles,
  modelRenderBudget,
  modelRenderSizeGate,
  sendFilesDownloadLimit,
  sendFilesViewImageLimit,
} from '#rpc/handlers/handle-send-files.js';

const capture = `attachments/${'a'.repeat(64)}.png`;
const captureWebp = `attachments/${'b'.repeat(64)}.webp`;
const exportedStl = '.tau/artifacts/call_1__models_card-holder.ts-stl/card-holder.stl';

const fileStat = (size: number): RpcFileStat => ({
  size,
  isDirectory: false,
  createdAt: '2026-12-10T00:00:00.000Z',
  modifiedAt: '2026-12-10T00:00:00.000Z',
});
const folderStat: RpcFileStat = {
  size: 0,
  isDirectory: true,
  createdAt: '2026-12-10T00:00:00.000Z',
  modifiedAt: '2026-12-10T00:00:00.000Z',
};

const coded = (code: string): Error => Object.assign(new Error(code), { code });

/**
 * A file system that answers `stat` from a table and throws on every read: the handler must never read a delivered
 * file's bytes. Writes are recorded.
 */
const fileSystemOf = (
  entries: Readonly<Record<string, RpcFileStat | Error>>,
): RpcFileSystem & { readonly written: Map<string, Uint8Array<ArrayBuffer>> } => {
  const written = new Map<string, Uint8Array<ArrayBuffer>>();
  const refuseRead = async (): Promise<never> => {
    throw new Error('send_files must not read a delivered file');
  };
  return {
    written,
    stat: vi.fn(async (path: string) => {
      const entry = entries[path];
      if (entry === undefined) {
        throw coded('ENOENT');
      }
      if (entry instanceof Error) {
        throw entry;
      }
      return entry;
    }),
    readFile: refuseRead,
    readBinaryFile: refuseRead,
    exists: vi.fn(async (path: string) => entries[path] !== undefined && !(entries[path] instanceof Error)),
    writeBinaryFile: vi.fn(async (path: string, data: Uint8Array<ArrayBuffer>) => {
      written.set(path, data);
    }),
    writeFile: refuseRead,
    writeFileChecked: refuseRead,
    deleteFileChecked: refuseRead,
    deleteFile: refuseRead,
    readdir: refuseRead,
    appendFile: refuseRead,
    editFile: refuseRead,
  };
};

const renderBytes = new Uint8Array([82, 73, 70, 70]);

const graphicsWith = (
  renderModelFile: RpcGraphicsClient['renderModelFile'],
): RpcGraphicsClient & { readonly outcomes: RpcRenderOutcomeEvent[] } => {
  const outcomes: RpcRenderOutcomeEvent[] = [];
  return {
    outcomes,
    exportModel: vi.fn(),
    ...(renderModelFile === undefined ? {} : { renderModelFile }),
    recordRenderOutcome: (event) => {
      outcomes.push(event);
    },
  };
};

const madeRender: NonNullable<RpcGraphicsClient['renderModelFile']> = async () => ({
  render: { name: 'render.webp', bytes: new Uint8Array(renderBytes), mimeType: 'image/webp' },
  outcome: 'made',
});

describe('handleSendFiles', () => {
  describe('schema', () => {
    const { inputSchema } = rpcSchemasRegistry[rpcName.sendFiles];

    it('should accept a caption, files, labelled views and sources, with the trusted call id', () => {
      expect(
        inputSchema.safeParse({
          toolCallId: toolCallIdSchema.parse('call_1'),
          caption: 'Card holder and bin',
          files: [{ path: exportedStl, source: 'models/card-holder.ts' }, { path: capture }],
          views: [{ path: captureWebp, label: 'Magnet pocket, underside', source: 'models/card-holder.ts' }],
        }).success,
      ).toBe(true);
    });

    it.each([
      ['a missing caption', { files: [{ path: 'a.stl' }] }],
      ['bare strings', { caption: 'Bracket', files: ['a.stl'] }],
      ['an asked display', { caption: 'Bracket', files: [{ path: 'a.stl', display: 'image' }] }],
      ['a per-file note', { caption: 'Bracket', files: [{ path: 'a.stl', note: 'primary' }] }],
      ['a named render', { caption: 'Bin', files: [{ path: 'a.stl', render: { path: 'a.webp' } }] }],
      ['an unlabelled view', { caption: 'Bin', files: [{ path: 'a.stl' }], views: [{ path: capture }] }],
      [
        'a view label over 40 characters',
        { caption: 'Bin', files: [{ path: 'a.stl' }], views: [{ path: capture, label: 'x'.repeat(41) }] },
      ],
      ['views without files', { caption: 'Bin', views: [{ path: capture, label: 'Lip' }] }],
      ['no files', { caption: 'Bin', files: [] }],
      [
        'thirteen files',
        { caption: 'Bin', files: Array.from({ length: 13 }, (_, index) => ({ path: `f${index}.stl` })) },
      ],
      ['an absolute path', { caption: 'Bin', files: [{ path: '/etc/passwd' }] }],
      ['a path outside the project', { caption: 'Bin', files: [{ path: '../secret.stl' }] }],
      ['a caption over 120 characters', { caption: 'x'.repeat(121), files: [{ path: 'a.stl' }] }],
    ])('should refuse %s', (_name, input) => {
      expect(inputSchema.safeParse({ toolCallId: 'call_1', ...input }).success).toBe(false);
    });
  });

  it('should answer a receipt for an existing project file without reading or writing anything', async () => {
    const fileSystem = fileSystemOf({ 'reports/test-results.md': fileStat(1200) });

    const result = await handleSendFiles(
      {
        toolCallId: toolCallIdSchema.parse('call_1'),
        caption: 'Test results',
        files: [{ path: 'reports/test-results.md' }],
      },
      { fileSystem },
    );

    expect(result).toEqual({
      success: true,
      files: [
        {
          path: 'reports/test-results.md',
          name: 'test-results.md',
          mimeType: 'application/octet-stream',
          byteLength: 1200,
        },
      ],
    });
    expect(sendFilesOutputSchema.safeParse({ files: result.success ? result.files : [] }).success).toBe(true);
    expect(fileSystem.written.size).toBe(0);
  });

  it('should refuse a path the view does not let it read with PERMISSION_DENIED', async () => {
    const fileSystem = fileSystemOf({ 'node_modules/x/index.js': coded('EACCES'), 'a.stl': fileStat(10) });

    const result = await handleSendFiles(
      {
        toolCallId: toolCallIdSchema.parse('call_1'),
        caption: 'Files',
        files: [{ path: 'a.stl' }, { path: 'node_modules/x/index.js' }],
      },
      { fileSystem },
    );

    expect(result).toEqual({
      success: false,
      errorCode: rpcClientErrorCode.permissionDenied,
      message: 'Not readable: node_modules/x/index.js',
    });
  });

  it('should name every missing path in one FILE_NOT_FOUND error', async () => {
    const fileSystem = fileSystemOf({ 'a.stl': fileStat(10) });

    const result = await handleSendFiles(
      {
        toolCallId: toolCallIdSchema.parse('call_1'),
        caption: 'Files',
        files: [{ path: 'gone.stl' }, { path: 'a.stl' }, { path: 'also-gone.step' }],
      },
      { fileSystem },
    );

    expect(result).toEqual({
      success: false,
      errorCode: rpcClientErrorCode.fileNotFound,
      message: 'Not found: gone.stl, also-gone.step',
    });
  });

  it('should refuse a folder', async () => {
    const fileSystem = fileSystemOf({ exports: folderStat });

    const result = await handleSendFiles(
      { toolCallId: toolCallIdSchema.parse('call_1'), caption: 'Files', files: [{ path: 'exports' }] },
      { fileSystem },
    );

    expect(result).toEqual({
      success: false,
      errorCode: rpcClientErrorCode.validationError,
      message: 'exports is a folder. Name its files or send an archive.',
    });
  });

  it('should refuse a file larger than 256 MiB', async () => {
    const fileSystem = fileSystemOf({ 'scan.ply': fileStat(sendFilesDownloadLimit + 1) });

    const result = await handleSendFiles(
      { toolCallId: toolCallIdSchema.parse('call_1'), caption: 'Scan', files: [{ path: 'scan.ply' }] },
      { fileSystem },
    );

    expect(result).toEqual({
      success: false,
      errorCode: rpcClientErrorCode.validationError,
      message: 'scan.ply is larger than 256 MiB and cannot be downloaded.',
    });
  });

  it('should refuse a path listed twice, across files and views', async () => {
    const fileSystem = fileSystemOf({ 'drawing.png': fileStat(10) });

    const result = await handleSendFiles(
      {
        toolCallId: toolCallIdSchema.parse('call_1'),
        caption: 'Drawing',
        files: [{ path: 'drawing.png' }],
        views: [{ path: 'drawing.png', label: 'Front' }],
      },
      { fileSystem },
    );

    expect(result).toEqual({
      success: false,
      errorCode: rpcClientErrorCode.validationError,
      message: 'drawing.png is listed twice.',
    });
  });

  it('should refuse two files that would download under one name, compared without case, and name both', async () => {
    const body = '.tau/artifacts/call_1__main.scad~0a1b2c3d-3mf/main.3mf';
    const roof = '.tau/artifacts/call_2__main.scad~4e5f6a7b-3mf/Main.3mf';
    const fileSystem = fileSystemOf({ [body]: fileStat(10), [roof]: fileStat(10) });

    const result = await handleSendFiles(
      { toolCallId: toolCallIdSchema.parse('call_3'), caption: 'Dollhouse', files: [{ path: body }, { path: roof }] },
      { fileSystem },
    );

    expect(result).toEqual({
      success: false,
      errorCode: rpcClientErrorCode.validationError,
      message: `${body} and ${roof} would both download as main.3mf. Give each file its own name: export it again with \`name\`, then send the new paths.`,
    });
  });

  it('should accept files of one stem in different formats, and captures beside a project image of any name', async () => {
    const stl = '.tau/artifacts/call_1__main.scad-stl/roof.stl';
    const step = '.tau/artifacts/call_2__main.scad-step/roof.step';
    const fileSystem = fileSystemOf({ [stl]: fileStat(10), [step]: fileStat(10) });

    const result = await handleSendFiles(
      {
        toolCallId: toolCallIdSchema.parse('call_3'),
        caption: 'Roof',
        files: [{ path: stl }, { path: step }, { path: capture }, { path: captureWebp }],
      },
      { fileSystem },
    );

    expect(result.success).toBe(true);
  });

  it.each([
    ['a file that is not an image', 'notes.md', fileStat(10)],
    ['an image over 4 MiB', 'drawing.png', fileStat(sendFilesViewImageLimit + 1)],
    ['a folder', 'drawings', folderStat],
  ])('should refuse a view that is %s', async (_name, path, stat) => {
    const fileSystem = fileSystemOf({ 'a.stl': fileStat(10), [path]: stat });

    const result = await handleSendFiles(
      {
        toolCallId: toolCallIdSchema.parse('call_1'),
        caption: 'Bin',
        files: [{ path: 'a.stl' }],
        views: [{ path, label: 'Notes' }],
      },
      { fileSystem },
    );

    expect(result).toEqual({
      success: false,
      errorCode: rpcClientErrorCode.validationError,
      message: `${path} is not an image a view can show. A view is a capture or a project image.`,
    });
  });

  it('should accept a project image within 4 MiB as a view, without reading it', async () => {
    const fileSystem = fileSystemOf({ 'a.stl': fileStat(10), 'drawings/front.jpg': fileStat(sendFilesViewImageLimit) });

    const result = await handleSendFiles(
      {
        toolCallId: toolCallIdSchema.parse('call_1'),
        caption: 'Bin',
        files: [{ path: 'a.stl' }],
        views: [{ path: 'drawings/front.jpg', label: 'Front' }],
      },
      { fileSystem },
    );

    expect(result).toMatchObject({ success: true });
  });

  it("should refuse a view whose source no file carries, naming the view's label", async () => {
    const fileSystem = fileSystemOf({ 'a.stl': fileStat(10) });

    const result = await handleSendFiles(
      {
        toolCallId: toolCallIdSchema.parse('call_1'),
        caption: 'Bin',
        files: [{ path: 'a.stl', source: 'models/lid.ts' }],
        views: [{ path: capture, label: 'Lip', source: 'models/bin.ts' }],
      },
      { fileSystem },
    );

    expect(result).toEqual({
      success: false,
      errorCode: rpcClientErrorCode.validationError,
      message: `No file has the source of view "Lip". Give that part's files the same source.`,
    });
  });

  it('should report every validation problem in one error, so one retry can fix all of them', async () => {
    const fileSystem = fileSystemOf({ exports: folderStat, 'big.stl': fileStat(sendFilesDownloadLimit + 1) });

    const result = await handleSendFiles(
      {
        toolCallId: toolCallIdSchema.parse('call_1'),
        caption: 'Files',
        files: [{ path: 'exports' }, { path: 'big.stl' }],
      },
      { fileSystem },
    );

    expect(result).toEqual({
      success: false,
      errorCode: rpcClientErrorCode.validationError,
      message:
        'exports is a folder. Name its files or send an archive. big.stl is larger than 256 MiB and cannot be downloaded.',
    });
  });

  it('should check a capture reference by its form alone and name it from the caption and its place', async () => {
    const fileSystem = fileSystemOf({ [exportedStl]: fileStat(2048) });

    const result = await handleSendFiles(
      {
        toolCallId: toolCallIdSchema.parse('call_1'),
        caption: 'Bracket from three angles',
        files: [{ path: capture }, { path: exportedStl }, { path: captureWebp }],
        views: [{ path: `attachments/${'c'.repeat(64)}.png`, label: 'Lip' }],
      },
      { fileSystem },
    );

    expect(result).toEqual({
      success: true,
      files: [
        { path: capture, name: 'bracket-from-three-angles-1.png', mimeType: 'image/png' },
        { path: exportedStl, name: 'card-holder.stl', mimeType: 'model/stl', byteLength: 2048 },
        { path: captureWebp, name: 'bracket-from-three-angles-2.webp', mimeType: 'image/webp' },
      ],
    });
    expect(fileSystem.stat).not.toHaveBeenCalledWith(capture);
    expect(fileSystem.stat).not.toHaveBeenCalledWith(captureWebp);
  });

  describe('renders', () => {
    it("should name an export's render found by one stat, and make no render call", async () => {
      const fileSystem = fileSystemOf({
        [exportedStl]: fileStat(2048),
        [`${exportedStl}.render.webp`]: fileStat(9000),
      });
      const renderModelFile = vi.fn(madeRender);
      const graphics = graphicsWith(renderModelFile);

      const result = await handleSendFiles(
        { toolCallId: toolCallIdSchema.parse('call_2'), caption: 'Card holder as STL', files: [{ path: exportedStl }] },
        { fileSystem, graphics },
      );

      expect(result).toMatchObject({
        success: true,
        files: [{ path: exportedStl, render: { path: `${exportedStl}.render.webp` } }],
      });
      expect(renderModelFile).not.toHaveBeenCalled();
      expect(fileSystem.written.size).toBe(0);
    });

    it("should render a project STEP and STL on send, in the call's own directory, and never write a delivered path", async () => {
      const fileSystem = fileSystemOf({
        'cad/mounting-plate.step': fileStat(200_000),
        'archive/base-v1.stl': fileStat(500_000),
      });
      const renderModelFile = vi.fn(madeRender);
      const graphics = graphicsWith(renderModelFile);

      const result = await handleSendFiles(
        {
          toolCallId: toolCallIdSchema.parse('call|3'),
          caption: 'Plate and base',
          files: [{ path: 'cad/mounting-plate.step' }, { path: 'archive/base-v1.stl' }],
        },
        { fileSystem, graphics },
      );

      expect(result).toMatchObject({
        success: true,
        files: [
          { render: { path: '.tau/artifacts/call_3__send/1-mounting-plate.step.render.webp' } },
          { render: { path: '.tau/artifacts/call_3__send/2-base-v1.stl.render.webp' } },
        ],
      });
      expect(renderModelFile.mock.calls.map(([file]) => file)).toEqual([
        { path: 'cad/mounting-plate.step' },
        { path: 'archive/base-v1.stl' },
      ]);
      expect([...fileSystem.written.keys()]).toEqual([
        '.tau/artifacts/call_3__send/1-mounting-plate.step.render.webp',
        '.tau/artifacts/call_3__send/2-base-v1.stl.render.webp',
      ]);
      expect(graphics.outcomes).toEqual([
        { tool: 'send_files', outcome: 'made' },
        { tool: 'send_files', outcome: 'made' },
      ]);
    });

    it('should start the renderer before it checks a delivered model, and not for a delivery with no model', async () => {
      const fileSystem = fileSystemOf({ 'cad/plate.step': fileStat(200_000), 'notes.txt': fileStat(10) });
      const warmModelRender = vi.fn();
      const graphics = { ...graphicsWith(vi.fn(madeRender)), warmModelRender };

      await handleSendFiles(
        { toolCallId: toolCallIdSchema.parse('call_w'), caption: 'Plate', files: [{ path: 'cad/plate.step' }] },
        { fileSystem, graphics },
      );
      expect(warmModelRender).toHaveBeenCalledOnce();
      expect(warmModelRender.mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(fileSystem.stat).mock.invocationCallOrder[0]!,
      );

      await handleSendFiles(
        { toolCallId: toolCallIdSchema.parse('call_n'), caption: 'Notes', files: [{ path: 'notes.txt' }] },
        { fileSystem, graphics },
      );
      expect(warmModelRender).toHaveBeenCalledOnce();
    });

    it('should never open a file past its size gate, and record it as too large', async () => {
      const fileSystem = fileSystemOf({
        'big.step': fileStat(modelRenderSizeGate.brep + 1),
        'big.stl': fileStat(modelRenderSizeGate.mesh + 1),
      });
      const renderModelFile = vi.fn(madeRender);
      const graphics = graphicsWith(renderModelFile);

      const result = await handleSendFiles(
        {
          toolCallId: toolCallIdSchema.parse('call_4'),
          caption: 'Big parts',
          files: [{ path: 'big.step' }, { path: 'big.stl' }],
        },
        { fileSystem, graphics },
      );

      expect(result).toMatchObject({ success: true });
      expect(result.success && result.files.some((file) => 'render' in file)).toBe(false);
      expect(renderModelFile).not.toHaveBeenCalled();
      expect(graphics.outcomes.map(({ outcome }) => outcome)).toEqual(['too-large', 'too-large']);
    });

    it('should return within the budget with the renders made so far, writing nothing late', async () => {
      const fileSystem = fileSystemOf({ 'a.stl': fileStat(100), 'b.stl': fileStat(100), 'c.stl': fileStat(100) });
      let calls = 0;
      const renderModelFile = vi.fn(async (_file: { path: string }, signal: AbortSignal) => {
        calls += 1;
        if (calls === 1) {
          return madeRender(_file, signal);
        }
        /* The second render outlives the budget: it answers only once the budget has fired. */
        await new Promise((resolve) => {
          signal.addEventListener('abort', resolve, { once: true });
        });
        return madeRender(_file, signal);
      });
      const graphics = graphicsWith(renderModelFile);

      /* The real 2 s budget: `AbortSignal.timeout` runs on the platform's own clock, which fake timers do not move. */
      const pending = handleSendFiles(
        {
          toolCallId: toolCallIdSchema.parse('call_5'),
          caption: 'Three parts',
          files: [{ path: 'a.stl' }, { path: 'b.stl' }, { path: 'c.stl' }],
        },
        { fileSystem, graphics },
      );
      const started = performance.now();
      const result = await pending;

      expect(performance.now() - started).toBeLessThan(modelRenderBudget + 1000);

      expect(result).toMatchObject({
        success: true,
        files: [{ path: 'a.stl', render: { path: '.tau/artifacts/call_5__send/1-a.stl.render.webp' } }, {}, {}],
      });
      expect(result.success && result.files.filter((file) => 'render' in file)).toHaveLength(1);
      expect([...fileSystem.written.keys()]).toEqual(['.tau/artifacts/call_5__send/1-a.stl.render.webp']);
      expect(renderModelFile).toHaveBeenCalledTimes(2);
      expect(graphics.outcomes.map(({ outcome }) => outcome)).toEqual(['made', 'timeout', 'timeout']);
    });

    it('should leave the receipt without a render and the call successful when a render fails or its write fails', async () => {
      const fileSystem = fileSystemOf({ 'a.stl': fileStat(100), 'b.step': fileStat(100) });
      fileSystem.writeBinaryFile = vi.fn(async () => {
        throw coded('EROFS');
      });
      const graphics = graphicsWith(async ({ path }) =>
        path === 'a.stl' ? { outcome: 'adapter-unavailable' } : madeRender({ path }, new AbortController().signal),
      );

      const result = await handleSendFiles(
        {
          toolCallId: toolCallIdSchema.parse('call_6'),
          caption: 'Parts',
          files: [{ path: 'a.stl' }, { path: 'b.step' }],
        },
        { fileSystem, graphics },
      );

      expect(result).toEqual({
        success: true,
        files: [
          { path: 'a.stl', name: 'a.stl', mimeType: 'model/stl', byteLength: 100 },
          { path: 'b.step', name: 'b.step', mimeType: 'application/step', byteLength: 100 },
        ],
      });
      expect(graphics.outcomes.map(({ outcome }) => outcome)).toEqual(['adapter-unavailable', 'made']);
    });

    it('should make no render on send without the render port, and none for a file that is not a model', async () => {
      const fileSystem = fileSystemOf({ 'a.stl': fileStat(100), 'notes.md': fileStat(100) });
      const renderModelFile = vi.fn(madeRender);

      const withoutPort = await handleSendFiles(
        { toolCallId: toolCallIdSchema.parse('call_7'), caption: 'Part', files: [{ path: 'a.stl' }] },
        { fileSystem, graphics: graphicsWith(undefined) },
      );
      const withoutGraphics = await handleSendFiles(
        { toolCallId: toolCallIdSchema.parse('call_7'), caption: 'Part', files: [{ path: 'a.stl' }] },
        { fileSystem },
      );
      const textFile = await handleSendFiles(
        { toolCallId: toolCallIdSchema.parse('call_7'), caption: 'Notes', files: [{ path: 'notes.md' }] },
        { fileSystem, graphics: graphicsWith(renderModelFile) },
      );

      for (const result of [withoutPort, withoutGraphics, textFile]) {
        expect(result.success && result.files.some((file) => 'render' in file)).toBe(false);
      }
      expect(renderModelFile).not.toHaveBeenCalled();
      expect(fileSystem.written.size).toBe(0);
    });
  });
});
