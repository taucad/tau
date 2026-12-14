// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { desktopAgentHostId, originAgentHostId } from '@taucad/project-core/agent-host-id';
import {
  AgentHostPlacementError,
  assertOriginServesProject,
  localAgentHostId,
  openProjectAgentHostChannel,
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

/** An open socket that records the URL it was dialled on and answers nothing. */
const recordingSocket =
  (urls: string[]) =>
  (url: string): WebSocket => {
    urls.push(url);
    return {
      readyState: 1,
      binaryType: 'arraybuffer',
      send: () => undefined,
      close: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    } as unknown as WebSocket;
  };

describe('openProjectAgentHostChannel (served-folder TS-4, N8)', () => {
  it('should name the project root and id on the origin upgrade, as desktop names them to its launcher', async () => {
    const urls: string[] = [];
    const client = await openProjectAgentHostChannel(originAgentHostId, 'prj_1', {
      origin: 'http://127.0.0.1:7777',
      createSocket: recordingSocket(urls),
      /* A migrated row: its key is its project id. */
      readConfig: config({ ...diskProject('/Users/x/parts', 'lamp'), projectId: 'prj_1' }),
    });

    expect(urls).toHaveLength(1);
    const url = new URL(urls[0]!);
    expect(url.origin + url.pathname).toBe('ws://127.0.0.1:7777/agent');
    expect(url.searchParams.get('root')).toBe(served);
    expect(url.searchParams.get('project')).toBe('prj_1');
    client.close();
  });

  /* Project identity W8: a minted copy's route key is never a project id the daemon could compare. */
  it('should name the row’s project id on the origin upgrade for a working copy dialled by its minted key', async () => {
    const urls: string[] = [];
    const readConfig = config(diskProject('/Users/x/parts', 'lamp'));
    const client = await openProjectAgentHostChannel(originAgentHostId, 'wc_copy', {
      origin: 'http://127.0.0.1:7777',
      createSocket: recordingSocket(urls),
      readConfig,
    });

    expect(readConfig).toHaveBeenCalledWith('wc_copy');
    expect(new URL(urls[0]!).searchParams.get('project')).toBe('prj_1');
    client.close();
  });

  it('should tell the desktop launcher the row’s project id and the working copy’s route key apart', async () => {
    const connect = vi.fn(async () => new MessageChannel().port1 as unknown as MessagePort);
    const client = await openProjectAgentHostChannel(desktopAgentHostId, 'wc_copy', {
      bridge: () => ({ agentHost: { connect } }),
      machinesSetting: async () => false,
      readConfig: config(diskProject('/Users/x/parts', 'lamp')),
    });

    expect(connect).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ workspaceRoot: served, projectId: 'prj_1', routeKey: 'wc_copy' }),
    );
    client.close();
  });

  /* W7: a row added since the store upgrade has a minted key, which is not the folder's project id the daemon checks. */
  it('should name the project id its row read at the folder, not a minted copy’s route key', async () => {
    const urls: string[] = [];
    const readConfig = config({ ...diskProject('/Users/x/parts', 'lamp'), projectId: 'proj_2' });
    const client = await openProjectAgentHostChannel(originAgentHostId, 'wc_mintedservedcopy00000', {
      origin: 'http://127.0.0.1:7777',
      createSocket: recordingSocket(urls),
      readConfig,
    });

    expect(readConfig).toHaveBeenCalledWith('wc_mintedservedcopy00000');
    expect(urls).toHaveLength(1);
    const url = new URL(urls[0]!);
    expect(url.searchParams.get('root')).toBe(served);
    expect(url.searchParams.get('project')).toBe('proj_2');
    client.close();
  });

  it('should dial the origin by id alone for a project with no root on disk, so its chats stay readable', async () => {
    const urls: string[] = [];
    const client = await openProjectAgentHostChannel(originAgentHostId, 'proj_1', {
      origin: 'http://127.0.0.1:7777',
      createSocket: recordingSocket(urls),
      readConfig: config(browserProject),
    });

    expect(urls).toEqual(['ws://127.0.0.1:7777/agent']);
    client.close();
  });
});

describe('localAgentHostId', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('should be the page worker on a page no daemon served', () => {
    vi.stubGlobal('document', { cookie: '' });
    vi.stubGlobal('location', { host: '127.0.0.1:7777', origin: 'http://127.0.0.1:7777' });

    expect(localAgentHostId()).toBeUndefined();
  });

  it('should be the daemon that served the page, by its marker cookie (N2)', () => {
    vi.stubGlobal('document', { cookie: 'tau_host_served=127.0.0.1%3A7777' });
    vi.stubGlobal('location', { host: '127.0.0.1:7777', origin: 'http://127.0.0.1:7777' });

    expect(localAgentHostId()).toBe('origin');
  });

  it('should not take a marker another port on the same name set', () => {
    vi.stubGlobal('document', { cookie: 'tau_host_served=127.0.0.1%3A8888' });
    vi.stubGlobal('location', { host: '127.0.0.1:7777', origin: 'http://127.0.0.1:7777' });

    expect(localAgentHostId()).toBeUndefined();
  });
});
