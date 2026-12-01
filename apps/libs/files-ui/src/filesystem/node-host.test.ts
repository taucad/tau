// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  isServedPage,
  nodeHost,
  resetServedWorkspace,
  servedWorkspace,
  servedWorkspacePath,
} from '#filesystem/node-host.js';
import type { DesktopBridge } from '#filesystem/desktop-bridge.js';

const bridge = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('#filesystem/desktop-bridge.js', () => ({ desktopBridge: () => bridge.current }));

const host = '127.0.0.1:4455';
const served = { cookie: `theme=dark; tau_host_served=${host}`, host };
const workspace = { v: 1, root: '/Users/x/parts', directory: 'lamp', projectId: 'proj_lampLampLampLampLampL' };
const answering = (body: unknown, status = 200) =>
  vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body), { status }));

afterEach(() => {
  bridge.current = undefined;
  resetServedWorkspace();
});

describe('isServedPage', () => {
  it('should be true when the marker names this page’s host', () => {
    expect(isServedPage(served)).toBe(true);
    expect(isServedPage({ cookie: `tau_host_served=${encodeURIComponent('[::1]:4455')}`, host: '[::1]:4455' })).toBe(
      true,
    );
  });

  it.each([
    ['no cookie at all', { cookie: '', host }],
    ['another daemon’s marker on the same host name', { cookie: 'tau_host_served=127.0.0.1:9999', host }],
    ['a cookie whose name only ends with the marker’s', { cookie: `x_tau_host_served=${host}`, host }],
    ['a marker with no value', { cookie: 'tau_host_served=', host }],
    ['a page with no host', { cookie: `tau_host_served=${host}`, host: '' }],
  ])('should be false with %s', (_, environment) => {
    expect(isServedPage(environment)).toBe(false);
  });

  it('should be false where there is no document', () => {
    expect(isServedPage()).toBe(false);
  });
});

describe('servedWorkspace', () => {
  it('should ask the daemon once, same-origin with the cookie, and keep the answer', async () => {
    const fetchMock = answering({ ...workspace, later: 'key' });

    const first = await servedWorkspace({ fetch: fetchMock, environment: served });
    const second = await servedWorkspace({ fetch: fetchMock, environment: served });

    expect(first).toEqual({ root: '/Users/x/parts', directory: 'lamp', projectId: 'proj_lampLampLampLampLampL' });
    expect(second).toBe(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      servedWorkspacePath,
      expect.objectContaining({ credentials: 'same-origin', cache: 'no-store' }),
    );
  });

  it('should not ask on a page no daemon served', async () => {
    const fetchMock = answering(workspace);

    await expect(servedWorkspace({ fetch: fetchMock, environment: { cookie: '', host } })).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['a refusal', answering({}, 401)],
    ['a body of another version', answering({ ...workspace, v: 2 })],
    ['a body with no directory', answering({ v: 1, root: '/Users/x/parts', projectId: 'proj_lampLampLampLampLampL' })],
  ])('should reject %s and ask again next time', async (_, fetchMock) => {
    await expect(servedWorkspace({ fetch: fetchMock, environment: served })).rejects.toThrow();

    const retry = answering(workspace);
    await expect(servedWorkspace({ fetch: retry, environment: served })).resolves.toMatchObject({ directory: 'lamp' });
  });
});

describe('nodeHost', () => {
  it('should be absent on a page with no shell and no marker', () => {
    expect(nodeHost({ cookie: '', host })).toBeUndefined();
  });

  it('should be the desktop shell’s filesystem and folders when the shell is present', () => {
    const nodeFs = { homeRoot: '/Users/x/Library/tau/home', connect: vi.fn() };
    const directories = { list: vi.fn(), onChange: vi.fn(), disconnect: vi.fn(), readMarker: vi.fn() };
    bridge.current = { nodeFs, directories } as unknown as DesktopBridge;

    const found = nodeHost(served);

    expect(found?.kind).toBe('desktop');
    expect(found?.nodeFs).toBe(nodeFs);
    expect(found?.directories).toBe(directories);
  });

  it('should be the origin daemon on a page it served: no Home root, no picker, no disconnect', () => {
    const found = nodeHost(served);

    expect(found?.kind).toBe('origin');
    expect(found?.nodeFs.homeRoot).toBeUndefined();
    expect(found?.directories?.disconnect).toBeUndefined();
    expect(found?.directories?.readMarker).toBeUndefined();
    expect(found?.directories?.onChange(() => undefined)).toBeTypeOf('function');
  });
});
