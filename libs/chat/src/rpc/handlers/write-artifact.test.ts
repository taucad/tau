import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { ExportFile } from '@taucad/types';
import type { RpcFileSystem } from '#rpc/rpc-dependencies.js';
import {
  artifactSourceKey,
  exportFileName,
  modelRenderPath,
  slugifyTargetFile,
  writeArtifactSet,
} from '#rpc/handlers/write-artifact.js';

const file = (name: string, bytes: number[]): ExportFile => ({
  name,
  mimeType: 'application/octet-stream',
  bytes: new Uint8Array(bytes),
});

describe('export naming and the source key', () => {
  it('should name a one-file export after its source and keep a set of several files under the producer names', () => {
    expect(exportFileName('models/card-holder.ts', ['model.stl'], 'model.stl')).toBe('card-holder.stl');
    expect(exportFileName('main.scad', ['assembly.step'], 'assembly.step')).toBe('main.step');
    expect(exportFileName('models/bin.ts', ['model.gcode.3mf'], 'model.gcode.3mf')).toBe('bin.gcode.3mf');
    expect(exportFileName('models/bin.ts', ['report'], 'report')).toBe('bin');
    expect(exportFileName('models/bin.ts', ['model.obj', 'model.mtl'], 'model.mtl')).toBe('model.mtl');
  });

  it('should give two exports of one source one key, and exports of two sources two keys', () => {
    const stl = artifactSourceKey('.tau/artifacts/call_1__models_card-holder.ts-stl/card-holder.stl');
    const step = artifactSourceKey('.tau/artifacts/call_2__models_card-holder.ts-step-ap214/card-holder.step');
    const bin = artifactSourceKey('.tau/artifacts/call_3__models_bin.ts-stl/bin.stl');

    expect(stl).toBe('models_card-holder.ts');
    expect(step).toBe(stl);
    expect(bin).toBe('models_bin.ts');
  });

  it('should give no key to a path that is not an export artifact', () => {
    expect(artifactSourceKey('models/card-holder.stl')).toBeUndefined();
    expect(artifactSourceKey('.tau/artifacts/call_1__send/1-plate.step.render.webp')).toBeUndefined();
    expect(artifactSourceKey('.tau/artifacts/card-holder.stl')).toBeUndefined();
  });

  it('should place a render beside its primary file under the primary name', () => {
    expect(modelRenderPath('.tau/artifacts/call_1__main.ts-stl/main.stl')).toBe(
      '.tau/artifacts/call_1__main.ts-stl/main.stl.render.webp',
    );
  });
});

describe('writeArtifactSet helpers', () => {
  it('should slugify path separators and disallowed chars', () => {
    expect(slugifyTargetFile('lib/sub/PEN.ts')).toBe('lib_sub_PEN.ts');
    expect(slugifyTargetFile('unicode-名前.ts')).toBe('unicode-__.ts');
    expect(slugifyTargetFile('a/../b.ts')).toBe('a_.._b.ts');
  });

  it('should persist every artifact in producer order under one export directory', async () => {
    const fileSystem = mock<RpcFileSystem>();
    fileSystem.writeBinaryFile.mockResolvedValue(undefined);

    const result = await writeArtifactSet(
      {
        toolCallId: 'tc-7',
        targetFile: 'src/main.ts',
        format: 'gltf',
        files: [file('model.gltf', [1, 2]), file('buffers/model.bin', [3])],
      },
      fileSystem,
    );

    expect(result).toEqual([
      {
        name: 'model.gltf',
        artifactPath: '.tau/artifacts/tc-7__src_main.ts-gltf/model.gltf',
        mimeType: 'application/octet-stream',
        byteLength: 2,
      },
      {
        name: 'buffers/model.bin',
        artifactPath: '.tau/artifacts/tc-7__src_main.ts-gltf/buffers/model.bin',
        mimeType: 'application/octet-stream',
        byteLength: 1,
      },
    ]);
    expect(fileSystem.writeBinaryFile.mock.calls).toEqual([
      ['.tau/artifacts/tc-7__src_main.ts-gltf/model.gltf', new Uint8Array([1, 2])],
      ['.tau/artifacts/tc-7__src_main.ts-gltf/buffers/model.bin', new Uint8Array([3])],
    ]);
  });

  it.each([
    { toolCallId: 'call_abc123|fc_def456', directory: 'call_abc123_fc_def456__main.scad-glb' },
    { toolCallId: 'toolu_01ABCdef', directory: 'toolu_01ABCdef__main.scad-glb' },
  ])('should name the export directory $directory for tool call id $toolCallId', async ({ toolCallId, directory }) => {
    const fileSystem = mock<RpcFileSystem>();
    fileSystem.writeBinaryFile.mockResolvedValue(undefined);

    const result = await writeArtifactSet(
      { toolCallId, targetFile: 'main.scad', format: 'glb', files: [file('model.glb', [1])] },
      fileSystem,
    );

    expect(result?.map((written) => written.artifactPath)).toEqual([`.tau/artifacts/${directory}/model.glb`]);
    expect(fileSystem.writeBinaryFile).toHaveBeenCalledWith(
      `.tau/artifacts/${directory}/model.glb`,
      new Uint8Array([1]),
    );
  });

  it.each([
    { label: 'empty', files: [] },
    { label: 'unsafe', files: [file('../model.bin', [1])] },
    { label: 'duplicate', files: [file('model.bin', [1]), file('model.bin', [2])] },
  ])('should reject $label artifact sets before writing', async ({ files }) => {
    const fileSystem = mock<RpcFileSystem>();

    await expect(
      writeArtifactSet({ toolCallId: 'tc-7', targetFile: 'main.ts', format: 'gltf', files }, fileSystem),
    ).resolves.toBeUndefined();
    expect(fileSystem.writeBinaryFile).not.toHaveBeenCalled();
  });
});
