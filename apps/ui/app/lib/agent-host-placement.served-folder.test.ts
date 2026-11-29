// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AgentHostPlacementError,
  assertOriginServesProject,
  resetOriginAgentHostAnswer,
  servedFolderRefusal,
} from '#lib/agent-host-placement.js';
import type { TauHostDescriptor } from '#lib/agent-host-placement.js';

const served = '/Users/x/parts/lamp';
const descriptor: TauHostDescriptor = { v: 1, agent: true, label: 'studio-mini', workspaceRoot: served };
const found = async (): Promise<TauHostDescriptor | undefined> => descriptor;

type ReadConfig = NonNullable<NonNullable<Parameters<typeof assertOriginServesProject>[1]>['readConfig']>;
/** One project's storage row, as the catalog would answer it. */
const config = (value: unknown) => vi.fn<ReadConfig>(async () => value as Awaited<ReturnType<ReadConfig>>);

const browserProject = { projectId: 'prj_1', backend: 'indexeddb', providerBasePath: 'new-project' };
const diskProject = (path: string, providerBasePath: string) => ({
  projectId: 'prj_1',
  backend: 'node',
  path,
  providerBasePath,
});

/* The origin's answer is recorded for the page's life: each test is a new page. */
afterEach(() => {
  resetOriginAgentHostAnswer();
});

describe('servedFolderRefusal', () => {
  it('should refuse a project stored in the browser, naming the served folder', () => {
    const refusal = servedFolderRefusal({ servedRoot: served, projectRoot: undefined });

    expect(refusal).toContain(served);
    expect(refusal).toContain('stored in this browser');
  });

  it('should refuse a project on disk in another folder, naming both', () => {
    const refusal = servedFolderRefusal({ servedRoot: served, projectRoot: '/Users/x/parts/lamp-2' });

    expect(refusal).toContain(served);
    expect(refusal).toContain('/Users/x/parts/lamp-2');
  });

  it('should refuse a parent and a child of the served folder', () => {
    expect(servedFolderRefusal({ servedRoot: served, projectRoot: '/Users/x/parts' })).toBeDefined();
    expect(servedFolderRefusal({ servedRoot: served, projectRoot: `${served}/sub` })).toBeDefined();
  });

  it.each([
    ['the same path', served, served],
    ['a trailing separator', `${served}/`, served],
    ['a Windows path under either separator', String.raw`C:\parts\lamp`, 'C:/parts/lamp/'],
  ])('should admit the served folder itself, spelled with %s', (_, servedRoot, projectRoot) => {
    expect(servedFolderRefusal({ servedRoot, projectRoot })).toBeUndefined();
  });

  it('should keep a backslash in a POSIX name distinct from a separator', () => {
    expect(servedFolderRefusal({ servedRoot: String.raw`/parts/a\b`, projectRoot: '/parts/a/b' })).toBeDefined();
  });

  it('should keep letter case distinct', () => {
    expect(servedFolderRefusal({ servedRoot: served, projectRoot: served.toUpperCase() })).toBeDefined();
  });
});

describe('assertOriginServesProject', () => {
  it('should refuse a browser-storage project with a typed error that names the served folder', async () => {
    const refused = assertOriginServesProject('prj_1', { discoverOrigin: found, readConfig: config(browserProject) });

    await expect(refused).rejects.toBeInstanceOf(AgentHostPlacementError);
    await expect(refused).rejects.toMatchObject({ code: 'ORIGIN_SERVES_ANOTHER_FOLDER', rung: 1 });
    await expect(refused).rejects.toThrow(served);
  });

  it('should refuse a project the catalog has no storage for', async () => {
    await expect(
      assertOriginServesProject('prj_1', { discoverOrigin: found, readConfig: config(undefined) }),
    ).rejects.toMatchObject({ code: 'ORIGIN_SERVES_ANOTHER_FOLDER' });
  });

  it('should refuse a project on disk beside the served folder', async () => {
    await expect(
      assertOriginServesProject('prj_1', {
        discoverOrigin: found,
        readConfig: config(diskProject('/Users/x/parts', 'lamp-2')),
      }),
    ).rejects.toMatchObject({ code: 'ORIGIN_SERVES_ANOTHER_FOLDER' });
  });

  it('should admit the project whose root and directory compose the served folder', async () => {
    await expect(
      assertOriginServesProject('prj_1', {
        discoverOrigin: found,
        readConfig: config(diskProject('/Users/x/parts', 'lamp')),
      }),
    ).resolves.toBeUndefined();
  });

  it('should leave an origin with no descriptor to the availability wait, without reading storage', async () => {
    const readConfig = config(browserProject);

    await expect(
      assertOriginServesProject('prj_1', { discoverOrigin: async () => undefined, readConfig }),
    ).resolves.toBeUndefined();
    await expect(
      assertOriginServesProject('prj_1', {
        discoverOrigin: async () => {
          throw new Error('offline');
        },
        readConfig,
      }),
    ).resolves.toBeUndefined();
    expect(readConfig).not.toHaveBeenCalled();
  });
});
