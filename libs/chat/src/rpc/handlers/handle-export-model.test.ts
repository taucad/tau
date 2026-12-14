import { toolCallIdSchema } from '@taucad/project-core/chat-history-id';
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { KernelIssue } from '@taucad/runtime';
import type { RpcFileSystem, RpcGraphicsClient } from '#rpc/rpc-dependencies.js';
import { rpcSchemasRegistry, rpcClientErrorCode } from '#schemas/rpc.schema.js';
import { rpcName } from '#constants/rpc.constants.js';
import { handleExportModel } from '#rpc/handlers/handle-export-model.js';

const exportModelInputSchema = rpcSchemasRegistry[rpcName.exportModel].inputSchema;

describe('handleExportModel', () => {
  it('should reject input missing toolCallId via Zod schema validation', () => {
    const result = exportModelInputSchema.safeParse({ targetFile: 'main.ts', to: 'glb' });
    expect(result.success).toBe(false);
  });

  it('should reject an empty toolCallId, which no tool call id parses', () => {
    const result = exportModelInputSchema.safeParse({ toolCallId: '', targetFile: 'main.ts', to: 'glb' });
    expect(result.success).toBe(false);
  });

  it('should accept full input', () => {
    const result = exportModelInputSchema.safeParse({
      toolCallId: 'tc-1',
      targetFile: 'main.ts',
      to: 'step',
    });
    expect(result.success).toBe(true);
  });

  it('should call graphics.exportModel with targetFile and to', async () => {
    const graphics = mock<RpcGraphicsClient>();
    graphics.exportModel.mockResolvedValue({
      success: true,
      exportId: 'board',
      files: [{ name: 'model.step', bytes: new Uint8Array([9, 9, 9]), mimeType: 'application/step' }],
    });
    const fileSystem = mock<RpcFileSystem>();
    fileSystem.writeBinaryFile.mockResolvedValue(undefined);

    await handleExportModel(
      { toolCallId: toolCallIdSchema.parse('tc-1'), targetFile: 'src/pen.ts', to: 'stl' },
      { graphics, fileSystem },
    );

    expect(graphics.exportModel).toHaveBeenCalledWith({ targetFile: 'src/pen.ts', to: 'stl' }, undefined);
  });

  it('should forward host export options to graphics.exportModel as given', async () => {
    const graphics = mock<RpcGraphicsClient>();
    graphics.exportModel.mockResolvedValue({
      success: true,
      exportId: 'board',
      files: [{ name: 'model.gcode.3mf', bytes: new Uint8Array([7]), mimeType: 'application/vnd.bambulab.gcode-3mf' }],
    });
    const fileSystem = mock<RpcFileSystem>();
    fileSystem.writeBinaryFile.mockResolvedValue(undefined);

    await handleExportModel(
      {
        toolCallId: toolCallIdSchema.parse('tc-1'),
        targetFile: 'src/pen.ts',
        to: 'gcode.3mf',
        options: { preset: 'fine', walls: 3 },
      },
      { graphics, fileSystem },
    );

    expect(graphics.exportModel).toHaveBeenCalledWith(
      { targetFile: 'src/pen.ts', to: 'gcode.3mf', options: { preset: 'fine', walls: 3 } },
      undefined,
    );
  });

  it('should forward a content request to graphics.exportModel as given', async () => {
    const graphics = mock<RpcGraphicsClient>();
    graphics.exportModel.mockResolvedValue({
      success: true,
      exportId: 'glb',
      files: [{ name: 'model.glb', bytes: new Uint8Array([1]), mimeType: 'model/gltf-binary' }],
    });
    const fileSystem = mock<RpcFileSystem>();
    fileSystem.writeBinaryFile.mockResolvedValue(undefined);

    await handleExportModel(
      {
        toolCallId: toolCallIdSchema.parse('tc-1'),
        targetFile: 'main.ts',
        to: 'glb',
        content: { includeTopology: true },
      },
      { graphics, fileSystem },
    );

    expect(graphics.exportModel).toHaveBeenCalledWith(
      { targetFile: 'main.ts', to: 'glb', content: { includeTopology: true } },
      undefined,
    );
  });

  it('should embed slug(targetFile) and to in artifactPath', async () => {
    const graphics = mock<RpcGraphicsClient>();
    graphics.exportModel.mockResolvedValue({
      success: true,
      exportId: 'board',
      sourceRevision: {
        entry: 'src/pen with spaces.ts',
        files: { 'src/pen with spaces.ts': `sha256:${'a'.repeat(64)}` },
      },
      files: [
        { name: 'model.obj', bytes: new Uint8Array([1, 2]), mimeType: 'model/obj' },
        { name: 'materials/model.mtl', bytes: new Uint8Array([3]), mimeType: 'application/octet-stream' },
      ],
    });
    const fileSystem = mock<RpcFileSystem>();
    fileSystem.writeBinaryFile.mockResolvedValue(undefined);

    const result = await handleExportModel(
      { toolCallId: toolCallIdSchema.parse('tc-42'), targetFile: 'src/pen with spaces.ts', to: 'stl' },
      { graphics, fileSystem },
    );

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.files).toEqual([
        {
          name: 'model.obj',
          artifactPath: '.tau/artifacts/tc-42__src_pen_with_spaces.ts-stl/model.obj',
          mimeType: 'model/obj',
          byteLength: 2,
        },
        {
          name: 'materials/model.mtl',
          artifactPath: '.tau/artifacts/tc-42__src_pen_with_spaces.ts-stl/materials/model.mtl',
          mimeType: 'application/octet-stream',
          byteLength: 1,
        },
      ]);
      expect(result.to).toBe('stl');
      expect(result.exportId).toBe('board');
      expect(result.sourceRevision).toEqual({
        entry: 'src/pen with spaces.ts',
        files: { 'src/pen with spaces.ts': `sha256:${'a'.repeat(64)}` },
      });
    }
  });

  it('should name a one-file export after its source and write the render beside it', async () => {
    const graphics = mock<RpcGraphicsClient>();
    const recordRenderOutcome = vi.fn();
    graphics.recordRenderOutcome = recordRenderOutcome;
    graphics.exportModel.mockResolvedValue({
      success: true,
      exportId: 'stl',
      files: [{ name: 'model.stl', bytes: new Uint8Array([1, 2, 3]), mimeType: 'model/stl' }],
      render: { name: 'render.webp', bytes: new Uint8Array([9]), mimeType: 'image/webp' },
      renderOutcome: 'made',
    });
    const fileSystem = mock<RpcFileSystem>();
    fileSystem.writeBinaryFile.mockResolvedValue(undefined);

    const result = await handleExportModel(
      { toolCallId: toolCallIdSchema.parse('call_1'), targetFile: 'models/card-holder.ts', to: 'stl' },
      { graphics, fileSystem },
    );

    const artifactPath = '.tau/artifacts/call_1__models_card-holder.ts-stl/card-holder.stl';
    expect(result).toMatchObject({
      success: true,
      files: [{ name: 'card-holder.stl', artifactPath, mimeType: 'model/stl', byteLength: 3 }],
      render: { path: `${artifactPath}.render.webp` },
    });
    expect(fileSystem.writeBinaryFile.mock.calls.map(([path]) => path)).toEqual([
      artifactPath,
      `${artifactPath}.render.webp`,
    ]);
    expect(recordRenderOutcome).toHaveBeenCalledExactlyOnceWith({ tool: 'export_model', outcome: 'made' });
  });

  it("should name each variant of one source by the call's name, in a folder of its own, with its render beside it", async () => {
    const graphics = mock<RpcGraphicsClient>();
    graphics.exportModel.mockResolvedValue({
      success: true,
      exportId: '3mf',
      files: [{ name: 'model.3mf', bytes: new Uint8Array([1]), mimeType: 'model/3mf' }],
      render: { name: 'render.webp', bytes: new Uint8Array([9]), mimeType: 'image/webp' },
      renderOutcome: 'made',
    });
    const fileSystem = mock<RpcFileSystem>();
    fileSystem.writeBinaryFile.mockResolvedValue(undefined);

    const body = await handleExportModel(
      {
        toolCallId: toolCallIdSchema.parse('call_1'),
        targetFile: 'main.scad',
        to: '3mf',
        parameters: { part: 'body' },
        name: 'body',
      },
      { graphics, fileSystem },
    );
    const roof = await handleExportModel(
      {
        toolCallId: toolCallIdSchema.parse('call_2'),
        targetFile: 'main.scad',
        to: '3mf',
        parameters: { part: 'roof' },
        name: 'roof',
      },
      { graphics, fileSystem },
    );

    const [bodyFile] = body.success ? body.files : [];
    const [roofFile] = roof.success ? roof.files : [];
    expect(bodyFile?.name).toBe('body.3mf');
    expect(roofFile?.name).toBe('roof.3mf');
    expect(bodyFile?.artifactPath).toMatch(/^\.tau\/artifacts\/call_1__main\.scad~[\da-f]{8}-3mf\/body\.3mf$/u);
    expect(roofFile?.artifactPath).toMatch(/^\.tau\/artifacts\/call_2__main\.scad~[\da-f]{8}-3mf\/roof\.3mf$/u);
    expect(bodyFile?.artifactPath.split('/')[2]!.slice(8)).not.toBe(roofFile?.artifactPath.split('/')[2]!.slice(8));
    expect(roof).toMatchObject({ render: { path: `${roofFile?.artifactPath}.render.webp` } });
    /* The name is the file's, never the kernel's: the client is asked for the export alone. */
    expect(graphics.exportModel).toHaveBeenLastCalledWith(
      { targetFile: 'main.scad', to: '3mf', parameters: { part: 'roof' } },
      undefined,
    );
  });

  it('should keep the names of a set of several files and say so in a warning when the call names it', async () => {
    const graphics = mock<RpcGraphicsClient>();
    graphics.exportModel.mockResolvedValue({
      success: true,
      exportId: 'obj',
      files: [
        { name: 'model.obj', bytes: new Uint8Array([1]), mimeType: 'model/obj' },
        { name: 'model.mtl', bytes: new Uint8Array([2]), mimeType: 'model/mtl' },
      ],
    });
    const fileSystem = mock<RpcFileSystem>();
    fileSystem.writeBinaryFile.mockResolvedValue(undefined);

    const result = await handleExportModel(
      { toolCallId: toolCallIdSchema.parse('call_1'), targetFile: 'main.scad', to: 'obj', name: 'roof' },
      { graphics, fileSystem },
    );

    expect(rpcSchemasRegistry[rpcName.exportModel].resultSchema.parse(result)).toMatchObject({
      success: true,
      files: [{ name: 'model.obj' }, { name: 'model.mtl' }],
      warnings: [
        {
          code: 'REPRESENTATION_UNSUPPORTED',
          severity: 'warning',
          message:
            'This export writes 2 files that refer to one another, so they keep their own names and `name` was not used.',
        },
      ],
    });
  });

  it.each([
    ['a path', 'parts/roof'],
    ['a leading dot', '.roof'],
    ['a reserved character', 'roof?'],
    ['nothing but spaces', '   '],
    ['more than 64 characters', 'r'.repeat(65)],
  ])('should refuse a name with %s', (_case, name) => {
    expect(
      exportModelInputSchema.safeParse({
        toolCallId: toolCallIdSchema.parse('tc-1'),
        targetFile: 'main.ts',
        to: 'stl',
        name,
      }).success,
    ).toBe(false);
  });

  it('should return no render for an export the client did not render, such as a text export', async () => {
    const graphics = mock<RpcGraphicsClient>();
    const recordRenderOutcome = vi.fn();
    graphics.recordRenderOutcome = recordRenderOutcome;
    graphics.exportModel.mockResolvedValue({
      success: true,
      exportId: 'bom',
      files: [{ name: 'bom.json', bytes: new Uint8Array([123, 125]), mimeType: 'application/json' }],
      renderOutcome: 'skipped',
    });
    const fileSystem = mock<RpcFileSystem>();
    fileSystem.writeBinaryFile.mockResolvedValue(undefined);

    const result = await handleExportModel(
      { toolCallId: toolCallIdSchema.parse('call_2'), targetFile: 'main.ts', to: 'bom' },
      { graphics, fileSystem },
    );

    expect(result).toMatchObject({ success: true, files: [{ name: 'main.json' }] });
    expect(result.success && 'render' in result).toBe(false);
    expect(fileSystem.writeBinaryFile).toHaveBeenCalledTimes(1);
    expect(recordRenderOutcome).toHaveBeenCalledExactlyOnceWith({ tool: 'export_model', outcome: 'skipped' });
  });

  it('should drop the render, never the export, when the render cannot be written', async () => {
    const graphics = mock<RpcGraphicsClient>();
    graphics.exportModel.mockResolvedValue({
      success: true,
      exportId: 'stl',
      files: [{ name: 'model.stl', bytes: new Uint8Array([1]), mimeType: 'model/stl' }],
      render: { name: 'render.webp', bytes: new Uint8Array([9]), mimeType: 'image/webp' },
      renderOutcome: 'made',
    });
    const fileSystem = mock<RpcFileSystem>();
    fileSystem.writeBinaryFile.mockImplementation(async (path) => {
      if (path.endsWith('.render.webp')) {
        throw Object.assign(new Error('read-only'), { code: 'EROFS' });
      }
    });

    const result = await handleExportModel(
      { toolCallId: toolCallIdSchema.parse('call_3'), targetFile: 'main.ts', to: 'stl' },
      { graphics, fileSystem },
    );

    expect(result).toMatchObject({ success: true, files: [{ name: 'main.stl' }] });
    expect(result.success && 'render' in result).toBe(false);
  });

  it('should keep a producer file that already holds the render name, and return no render', async () => {
    const graphics = mock<RpcGraphicsClient>();
    graphics.exportModel.mockResolvedValue({
      success: true,
      exportId: 'gltf',
      files: [
        { name: 'model.gltf', bytes: new Uint8Array([1]), mimeType: 'model/gltf+json' },
        { name: 'model.gltf.render.webp', bytes: new Uint8Array([2]), mimeType: 'image/webp' },
      ],
      render: { name: 'render.webp', bytes: new Uint8Array([9]), mimeType: 'image/webp' },
      renderOutcome: 'made',
    });
    const fileSystem = mock<RpcFileSystem>();
    fileSystem.writeBinaryFile.mockResolvedValue(undefined);

    const result = await handleExportModel(
      { toolCallId: toolCallIdSchema.parse('call_4'), targetFile: 'main.ts', to: 'gltf' },
      { graphics, fileSystem },
    );

    expect(result.success && 'render' in result).toBe(false);
    expect(fileSystem.writeBinaryFile).toHaveBeenCalledTimes(2);
  });

  it('should hand the validation of the exported files to the tool output', async () => {
    const graphics = mock<RpcGraphicsClient>();
    graphics.exportModel.mockResolvedValue({
      success: true,
      exportId: 'glb',
      files: [{ name: 'model.glb', bytes: new Uint8Array([1]), mimeType: 'model/gltf-binary' }],
      validation: { units: 'm', triangles: 12, watertight: true },
    });
    const fileSystem = mock<RpcFileSystem>();
    fileSystem.writeBinaryFile.mockResolvedValue(undefined);

    const result = await handleExportModel(
      { toolCallId: toolCallIdSchema.parse('tc-1'), targetFile: 'main.ts', to: 'glb' },
      { graphics, fileSystem },
    );

    expect(result).toMatchObject({ success: true, validation: { units: 'm', triangles: 12, watertight: true } });
  });

  it('should hand the warnings of a successful export to the tool output', async () => {
    const warning: KernelIssue = {
      message: 'Sliced in one colour: the printer profile has one filament for three model colours.',
      code: 'REPRESENTATION_UNSUPPORTED',
      severity: 'warning',
      details: { colors: ['#ff0000', '#00ff00', '#0000ff'] },
    };
    const graphics = mock<RpcGraphicsClient>();
    graphics.exportModel.mockResolvedValue({
      success: true,
      exportId: 'board',
      files: [{ name: 'model.gcode.3mf', bytes: new Uint8Array([7]), mimeType: 'application/vnd.bambulab.gcode-3mf' }],
      issues: [warning, { message: 'Sliced with Bambu Studio 2.0.', code: 'UNKNOWN', severity: 'info' }],
    });
    const fileSystem = mock<RpcFileSystem>();
    fileSystem.writeBinaryFile.mockResolvedValue(undefined);

    const result = await handleExportModel(
      { toolCallId: toolCallIdSchema.parse('tc-1'), targetFile: 'main.ts', to: 'gcode.3mf' },
      { graphics, fileSystem },
    );

    /* Only warnings reach the agent, and the wire schema keeps them. */
    expect(rpcSchemasRegistry[rpcName.exportModel].resultSchema.parse(result)).toMatchObject({
      success: true,
      warnings: [warning],
    });
    expect(result.success && result.warnings).toEqual([warning]);
  });

  it('should return IO_ERROR when write fails', async () => {
    const graphics = mock<RpcGraphicsClient>();
    graphics.exportModel.mockResolvedValue({
      success: true,
      exportId: 'board',
      files: [{ name: 'model.stl', bytes: new Uint8Array([1]), mimeType: 'model/stl' }],
    });
    const fileSystem = mock<RpcFileSystem>();
    fileSystem.writeBinaryFile.mockRejectedValue(new Error('disk full'));

    const result = await handleExportModel(
      { toolCallId: toolCallIdSchema.parse('tc-1'), targetFile: 'main.ts', to: 'stl' },
      { graphics, fileSystem },
    );

    expect(result).toEqual({
      success: false,
      errorCode: rpcClientErrorCode.ioError,
      message: 'Failed to persist export artifact to the project filesystem',
    });
  });

  it('should propagate graphics failure unchanged', async () => {
    const graphics = mock<RpcGraphicsClient>();
    graphics.exportModel.mockResolvedValue({
      success: false,
      errorCode: rpcClientErrorCode.unknown,
      message: 'boom',
    });
    const fileSystem = mock<RpcFileSystem>();

    const result = await handleExportModel(
      { toolCallId: toolCallIdSchema.parse('tc-1'), targetFile: 'main.ts', to: 'glb' },
      { graphics, fileSystem },
    );

    expect(result).toEqual({ success: false, errorCode: rpcClientErrorCode.unknown, message: 'boom' });
    expect(fileSystem.writeBinaryFile).not.toHaveBeenCalled();
  });

  it('does not persist artifacts after a non-cooperative export resolves into cancellation', async () => {
    const controller = new AbortController();
    const context = { signal: controller.signal };
    const graphics = mock<RpcGraphicsClient>();
    graphics.exportModel.mockImplementation(async (_input, receivedContext) => {
      expect(receivedContext).toBe(context);
      controller.abort(new Error('export stopped'));
      return {
        success: true,
        exportId: 'board',
        files: [{ name: 'model.stl', bytes: new Uint8Array([1]), mimeType: 'model/stl' }],
      };
    });
    const fileSystem = mock<RpcFileSystem>();

    await expect(
      handleExportModel(
        { toolCallId: toolCallIdSchema.parse('tc-1'), targetFile: 'main.ts', to: 'stl' },
        { graphics, fileSystem },
        context,
      ),
    ).rejects.toThrow('export stopped');
    expect(fileSystem.writeBinaryFile).not.toHaveBeenCalled();
  });
});
