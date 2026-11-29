import { describe, expect, it, vi } from 'vitest';
import type { RpcGeoSpecClient, RpcRuntimeClient } from '@taucad/chat/rpc';
import { checkProjectManifestReplacement, projectManifestSchemaUrl } from '@taucad/types';
import { createEntryAdoptionLatch, withEntryAdoption } from '#runtime/entry-adoption.js';
import type { EntryAdoptionFileSystem } from '#runtime/entry-adoption.js';

/* Blueprint D3: while main does not resolve, the first model a host renders becomes main. */

const memoryFiles = (initial: Record<string, string>) => {
  const files = new Map(Object.entries(initial));
  const fileSystem: EntryAdoptionFileSystem = {
    readFile: async (path) => {
      const text = files.get(path);
      if (text === undefined) {
        throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
      }
      return text;
    },
    writeFile: vi.fn(async (path: string, content: string) => {
      files.set(path, content);
    }),
    writeBinaryFile: vi.fn(async (path: string, data: Uint8Array<ArrayBuffer>) => {
      files.set(path, new TextDecoder().decode(data));
    }),
    exists: async (path) => files.has(path),
  };
  return { files, fileSystem };
};

const entryless = JSON.stringify({ name: 'Bracket', tags: ['x'], assets: {} });
type Evaluation = Awaited<ReturnType<RpcRuntimeClient['evaluateModel']>>;
const evaluation = (status: 'ready' | 'error'): Evaluation => {
  const result: unknown = { success: true, status };
  return result as Evaluation;
};
const ready = (): RpcRuntimeClient => ({
  evaluateModel: vi.fn(async () => evaluation('ready')),
});
const mainOf = (files: Map<string, string>): unknown =>
  (JSON.parse(files.get('tau.json')!) as { assets: { main?: { entryPath: string } } }).assets.main?.entryPath;

describe('withEntryAdoption', () => {
  it('writes the first ready evaluate_model target into tau.json and keeps every other field', async () => {
    const { files, fileSystem } = memoryFiles({ 'tau.json': entryless, 'bracket.ts': 'x' });
    const onAdopted = vi.fn();
    const { kernelClient } = withEntryAdoption({ kernelClient: ready() }, { fileSystem, onAdopted });

    await kernelClient.evaluateModel({ targetFile: 'bracket.ts' });

    expect(mainOf(files)).toBe('bracket.ts');
    expect(JSON.parse(files.get('tau.json')!)).toMatchObject({ name: 'Bracket', tags: ['x'] });
    expect(onAdopted).toHaveBeenCalledWith('bracket.ts');
  });

  it('adopts nothing once main resolves, and nothing from an evaluation in error', async () => {
    const { files, fileSystem } = memoryFiles({ 'tau.json': entryless, 'a.ts': 'x', 'b.ts': 'x' });
    const failing: RpcRuntimeClient = {
      evaluateModel: async () => evaluation('error'),
    };
    await withEntryAdoption({ kernelClient: failing }, { fileSystem }).kernelClient.evaluateModel({
      targetFile: 'a.ts',
    });
    expect(mainOf(files)).toBeUndefined();

    const { kernelClient } = withEntryAdoption({ kernelClient: ready() }, { fileSystem });
    await kernelClient.evaluateModel({ targetFile: 'a.ts' });
    await kernelClient.evaluateModel({ targetFile: 'b.ts' });
    expect(mainOf(files)).toBe('a.ts');
  });

  it('treats a main that names a missing file as entry-less', async () => {
    const manifest = JSON.stringify({ name: 'P', assets: { main: { entryPath: 'gone.ts', thumbnail: 't.webp' } } });
    const { files, fileSystem } = memoryFiles({ 'tau.json': manifest, 'model.scad': 'x' });
    await withEntryAdoption({ kernelClient: ready() }, { fileSystem }).kernelClient.evaluateModel({
      targetFile: 'model.scad',
    });
    expect(JSON.parse(files.get('tau.json')!)).toMatchObject({
      assets: { main: { entryPath: 'model.scad', thumbnail: 't.webp' } },
    });
  });

  it('adopts the first model a complete test_model load rendered', async () => {
    const { files, fileSystem } = memoryFiles({ 'tau.json': entryless, 'parts/vase.scad': 'x' });
    const output: unknown = {
      success: true,
      lineage: [
        {
          file: 'parts/check.geospec.ts',
          lineage: {
            loads: [{ status: 'complete', evidence: { sourceRevision: { entry: 'parts/vase.scad', files: {} } } }],
          },
        },
      ],
    };
    const geospec: RpcGeoSpecClient = {
      runTests: async () => output as Awaited<ReturnType<RpcGeoSpecClient['runTests']>>,
    };
    const adopted = withEntryAdoption({ kernelClient: ready(), geospec }, { fileSystem });
    const args: unknown = { files: ['parts/check.geospec.ts'] };
    await adopted.geospec.runTests(args as Parameters<RpcGeoSpecClient['runTests']>[0]);
    expect(mainOf(files)).toBe('parts/vase.scad');
  });

  it('writes the bound kernel’s missing package files before the first evaluation, keeping files already there', async () => {
    const { files, fileSystem } = memoryFiles({ 'tau.json': entryless, 'main.py': 'x', 'uv.lock': 'mine' });
    const order: string[] = [];
    const kernelClient: RpcRuntimeClient = {
      evaluateModel: async () => {
        order.push(files.has('pyproject.toml') ? 'evaluated-with-package' : 'evaluated-without');
        return evaluation('ready');
      },
    };
    const packageFiles = vi.fn(async () => ({
      'pyproject.toml': new TextEncoder().encode('[project]'),
      'uv.lock': new TextEncoder().encode('theirs'),
    }));
    await withEntryAdoption({ kernelClient }, { fileSystem, packageFiles }).kernelClient.evaluateModel({
      targetFile: 'main.py',
    });
    expect(order).toEqual(['evaluated-with-package']);
    expect(files.get('uv.lock')).toBe('mine');
    expect(packageFiles).toHaveBeenCalledWith(
      expect.objectContaining({ targetFile: 'main.py', projectName: 'Bracket' }),
    );
  });

  it('reports a refused main in the evaluate_model and test_model results, leaving the degraded tau.json as it was', async () => {
    /* A hand-written manifest without description and tags: the host refuses an implicit write (manifest Rule 15). */
    const degraded = JSON.stringify({ $schema: projectManifestSchemaUrl, name: 'Bracket', assets: {} });
    const { files, fileSystem } = memoryFiles({ 'tau.json': degraded, 'bracket.ts': 'x' });
    const guarded: typeof fileSystem = {
      ...fileSystem,
      writeFile: vi.fn(async (path: string, content: string) => {
        const refusal =
          path === 'tau.json' ? checkProjectManifestReplacement(new TextEncoder().encode(content)) : undefined;
        if (refusal !== undefined) {
          throw Object.assign(new Error(refusal), { code: 'VALIDATION_ERROR' });
        }
        await fileSystem.writeFile(path, content);
      }),
    };
    const onAdopted = vi.fn();
    const runTests: RpcGeoSpecClient['runTests'] = async () => {
      const output: unknown = {
        success: true,
        lineage: [
          {
            file: 'check.geospec.ts',
            lineage: {
              loads: [{ status: 'complete', evidence: { sourceRevision: { entry: 'bracket.ts', files: {} } } }],
            },
          },
        ],
      };
      return output as Awaited<ReturnType<RpcGeoSpecClient['runTests']>>;
    };
    const adopted = withEntryAdoption(
      { kernelClient: ready(), geospec: { runTests } },
      { fileSystem: guarded, onAdopted },
    );

    const evaluated = await adopted.kernelClient.evaluateModel({ targetFile: 'bracket.ts' });
    const args: unknown = { files: ['check.geospec.ts'] };
    const tested = await adopted.geospec.runTests(args as Parameters<RpcGeoSpecClient['runTests']>[0]);

    const refusal =
      'The main entry was not recorded: tau.json is not a valid project manifest (description: Invalid input: expected string, received undefined; tags: Invalid input: expected array, received undefined); fix it and set assets.main.entryPath to "bracket.ts".';
    expect(evaluated).toMatchObject({
      success: true,
      status: 'ready',
      kernelIssues: [{ code: 'INVALID_RECORD', severity: 'warning', message: refusal }],
    });
    expect(tested).toMatchObject({ success: true, manifestRefusal: refusal });
    expect(files.get('tau.json')).toBe(degraded);
    expect(onAdopted).not.toHaveBeenCalled();
  });

  it('passes a folder without tau.json, or with a manifest it cannot parse, through untouched', async () => {
    const folders: ReadonlyArray<Record<string, string>> = [{ 'a.ts': 'x' }, { 'tau.json': '{ not json', 'a.ts': 'x' }];
    const systems = folders.map((initial) => memoryFiles(initial).fileSystem);
    await Promise.all(
      systems.map(async (fileSystem) =>
        withEntryAdoption({ kernelClient: ready() }, { fileSystem }).kernelClient.evaluateModel({ targetFile: 'a.ts' }),
      ),
    );
    for (const fileSystem of systems) {
      expect(fileSystem.writeFile).not.toHaveBeenCalled();
    }
  });

  /* WP-4 of the parallel tool calls blueprint: what adoption knows, readable without waiting. */
  describe('the adoption latch', () => {
    it('starts unsettled, and is settled by the adoption that writes main', async () => {
      const latch = createEntryAdoptionLatch();
      const { fileSystem } = memoryFiles({ 'tau.json': entryless, 'bracket.ts': 'x' });
      expect(latch.mayAdopt()).toBe(true);

      await withEntryAdoption({ kernelClient: ready() }, { fileSystem, latch }).kernelClient.evaluateModel({
        targetFile: 'bracket.ts',
      });

      expect(latch.mayAdopt()).toBe(false);
      expect(latch.entryPath()).toBe('bracket.ts');
    });

    it('is settled by a verdict that fails on a project whose main resolves', async () => {
      const latch = createEntryAdoptionLatch();
      const manifest = JSON.stringify({ name: 'P', assets: { main: { entryPath: 'main.ts' } } });
      const { fileSystem } = memoryFiles({ 'tau.json': manifest, 'main.ts': 'x' });
      const failing: RpcRuntimeClient = { evaluateModel: async () => evaluation('error') };

      await withEntryAdoption({ kernelClient: failing }, { fileSystem, latch }).kernelClient.evaluateModel({
        targetFile: 'main.ts',
      });

      expect(latch.mayAdopt()).toBe(false);
      expect(latch.entryPath()).toBe('main.ts');
    });

    it('stays unsettled while the project is entry-less and no verdict has succeeded', async () => {
      const latch = createEntryAdoptionLatch();
      const { fileSystem } = memoryFiles({ 'tau.json': entryless, 'a.ts': 'x' });
      const failing: RpcRuntimeClient = { evaluateModel: async () => evaluation('error') };

      await withEntryAdoption({ kernelClient: failing }, { fileSystem, latch }).kernelClient.evaluateModel({
        targetFile: 'a.ts',
      });

      expect(latch.mayAdopt()).toBe(true);
    });

    it('is settled with no entry on a project that has no manifest to adopt into', async () => {
      const latch = createEntryAdoptionLatch();
      const { fileSystem } = memoryFiles({ 'a.ts': 'x' });

      await withEntryAdoption({ kernelClient: ready() }, { fileSystem, latch }).kernelClient.evaluateModel({
        targetFile: 'a.ts',
      });

      expect(latch.mayAdopt()).toBe(false);
      expect(latch.entryPath()).toBeUndefined();
    });

    it('may adopt again once unsettled', () => {
      const latch = createEntryAdoptionLatch();
      latch.settle('main.ts');
      latch.unsettle();
      expect(latch.mayAdopt()).toBe(true);
      expect(latch.entryPath()).toBeUndefined();
    });
  });
});
