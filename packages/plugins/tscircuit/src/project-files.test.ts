import { describe, expect, it, vi } from 'vitest';

import { projectFileReader, projectPathOfReference, projectReferencesIn } from '#project-files.js';

describe('projectPathOfReference', () => {
  it('should resolve relative and root-relative references against the project root', () => {
    expect(projectPathOfReference('./part.obj')).toBe('part.obj');
    expect(projectPathOfReference('/models/part.step')).toBe('models/part.step');
    expect(projectPathOfReference('./models/../part.glb?v=1#x')).toBe('part.glb');
    expect(projectPathOfReference('/models/my%20part.stl')).toBe('models/my part.stl');
  });

  it('should refuse URLs, data: URLs, footprinter strings and paths that leave the project', () => {
    expect(projectPathOfReference('https://parts.example.com/part.obj')).toBeUndefined();
    expect(projectPathOfReference('//parts.example.com/part.obj')).toBeUndefined();
    expect(projectPathOfReference('data:model/obj,v')).toBeUndefined();
    expect(projectPathOfReference('0402')).toBeUndefined();
    expect(projectPathOfReference('/')).toBeUndefined();
    expect(projectPathOfReference('/../outside.obj')).toBeUndefined();
  });
});

describe('projectReferencesIn', () => {
  it('should list each literal project reference once, sorted, and ignore URLs and other extensions', () => {
    const code = [
      `const a = { objUrl: "./models/part.obj" };`,
      `const b = { stepUrl: '/models/part.step?v=2' };`,
      'const c = `./footprints/two-pad.kicad_mod`;',
      `const d = "./models/part.obj";`,
      `const e = "https://parts.example.com/remote.glb";`,
      `const f = "./notes.txt";`,
    ].join('\n');

    expect(projectReferencesIn(code)).toEqual(['footprints/two-pad.kicad_mod', 'models/part.obj', 'models/part.step']);
  });
});

describe('projectFileReader', () => {
  it('should read an existing file and answer undefined for a missing one without reading it', async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    const filesystem = {
      exists: vi.fn(async (path: string) => path === 'part.glb'),
      readFile: vi.fn(async () => bytes),
    };
    const read = projectFileReader(filesystem);

    await expect(read('part.glb')).resolves.toBe(bytes);
    await expect(read('absent.glb')).resolves.toBeUndefined();
    expect(filesystem.readFile).toHaveBeenCalledTimes(1);
  });
});
