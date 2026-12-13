import { describe, expect, it } from 'vitest';

import {
  isProjectReferencePath,
  normalizeAssetImportAttributes,
  projectFileReference,
  resolveAssetIntent,
  splitAssetSpecifier,
} from '#asset-imports.js';

describe('asset imports', () => {
  it('normalizes supported attributes without moving source locations', async () => {
    const source = [
      "import text from './notes.txt' with { type: 'text' };",
      "import bytes from './shape.bin' with { type: 'bytes' };",
    ].join('\n');
    const result = await normalizeAssetImportAttributes(source);

    expect(result.code).toHaveLength(source.length);
    expect(result.code.split('\n').map((line) => line.length)).toEqual(source.split('\n').map((line) => line.length));
    expect(result.code).toContain("'./notes.txt?text'");
    expect(result.code).toContain("'./shape.bin?binary'");
    expect(result.rewrites).toHaveLength(2);
  });

  it('leaves unsupported attributes unchanged', async () => {
    const source = "import value from './data.json' with { type: 'json' };";
    await expect(normalizeAssetImportAttributes(source)).resolves.toEqual({ code: source, rewrites: [] });
  });

  it('uses query intent before attributes', () => {
    expect(splitAssetSpecifier('./shape.step?raw')).toEqual({
      specifier: './shape.step',
      suffix: '?raw',
      intent: 'text',
    });
    expect(resolveAssetIntent('?binary', { type: 'text' })).toBe('binary');
  });

  it('names upstream tscircuit static asset extensions as project-file references', () => {
    expect(
      ['part.glb', 'part.GLTF', 'a/b.obj', 'x.stl', 'x.step', 'x.stp', 'fp.kicad_mod'].map((path) =>
        isProjectReferencePath(path),
      ),
    ).toEqual([true, true, true, true, true, true, true]);
    expect(['main.ts', 'data.json', 'part.wrl', 'part.step.ts'].map((path) => isProjectReferencePath(path))).toEqual([
      false,
      false,
      false,
      false,
    ]);
    expect(projectFileReference('models/part.glb')).toBe('/models/part.glb');
  });
});
