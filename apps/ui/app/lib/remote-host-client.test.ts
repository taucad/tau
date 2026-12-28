import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateProjectId } from '@taucad/project-core/project-id';
import {
  createRemoteHostSession,
  listRemoteHosts,
  provisionCloudHost,
  RemoteHostApiError,
} from '#lib/remote-host-client.js';
import { exampleId } from '@taucad/ids/testing';
import { pairedDeviceIdSchema } from '@taucad/project-core/paired-device-id';

const deviceAgent1 = exampleId(pairedDeviceIdSchema, 'agent_1');

/* eslint-disable @typescript-eslint/naming-convention -- mock mirrors the runtime environment contract. */
const environment = vi.hoisted(() => ({ TAU_API_URL: 'https://initial-api.tau.test/' }));

vi.mock('#environment.config.js', () => ({ ENV: environment }));
/* eslint-enable @typescript-eslint/naming-convention -- mock mirrors the runtime environment contract. */

describe('remote host runtime environment', () => {
  afterEach(() => {
    environment.TAU_API_URL = 'https://initial-api.tau.test/';
    vi.restoreAllMocks();
  });

  it('reads TAU_API_URL when the request starts', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json([]));
    environment.TAU_API_URL = 'https://late-api.tau.test/';

    await listRemoteHosts();

    expect(fetch).toHaveBeenCalledWith(
      'https://late-api.tau.test/v1/agents',
      expect.objectContaining({ credentials: 'include' }),
    );
  });

  /* The API took any text for a cloud host's project until project ids had a format, and lists it as it is stored. */
  it('should list a cloud host whose project was named before project ids had a format, beside the others', async () => {
    const device = {
      id: deviceAgent1,
      label: 'Studio',
      createdAt: '2026-10-01T00:00:00.000Z',
      lastSeenAt: null,
      revokedAt: null,
      online: true,
    };
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json([
        { ...device, cloudProjectId: null },
        { ...device, id: 'agent_2', cloudProjectId: 'my-old-project' },
      ]),
    );

    await expect(listRemoteHosts()).resolves.toMatchObject([
      { id: 'agent_1', cloudProjectId: null },
      { id: 'agent_2', cloudProjectId: 'my-old-project' },
    ]);
  });

  it('should set aside alone, with a warning, a computer it cannot read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const device = {
      label: 'Studio',
      createdAt: '2026-10-01',
      lastSeenAt: '2026-10-01',
      revokedAt: null,
      online: true,
    };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json([
        { ...device, id: '' },
        { ...device, id: 'agent_1' },
      ]),
    );

    await expect(listRemoteHosts()).resolves.toMatchObject([{ id: 'agent_1' }]);
    // The list is read again and again, and the computer's last-seen time moves between reads.
    device.lastSeenAt = '2026-10-02';
    await expect(listRemoteHosts()).resolves.toMatchObject([{ id: 'agent_1' }]);
    expect(warn).toHaveBeenCalledOnce();
  });

  /*
   * The API refuses a session with a `code` and no `message` (`ConflictException
   * ({ code: 'BUSY' })` when the daemon is at capacity). Falling back to "Remote
   * compute request failed" threw that reason away, and the user was left with a
   * card that named nothing they could act on.
   */
  it('phrases the API refusal code instead of a generic failure', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ code: 'BUSY' }, { status: 409 }));

    const refusal = await createRemoteHostSession(deviceAgent1, '1.0.0').catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(RemoteHostApiError);
    expect(refusal).toMatchObject({ code: 'BUSY' });
    expect((refusal as Error).message).toMatch(/is busy/iu);
  });

  /*
   * The provisioner's own line ("no image", "Cannot connect to the Docker
   * daemon") is the only actionable fact in a cloud refusal, and it arrives in
   * the shared envelope's `error` field because `HttpExceptionFilter` maps a
   * string `message` there. Phrasing the code alone threw it away.
   */
  it('phrases a cloud provisioning refusal with the API reason', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json(
        {
          error: "Unable to find image 'tau-host:latest' locally",
          code: 'CLOUD_HOST_UNAVAILABLE',
          statusCode: 503,
        },
        { status: 503 },
      ),
    );

    const refusal = await provisionCloudHost(generateProjectId()).catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(RemoteHostApiError);
    expect(refusal).toMatchObject({ code: 'CLOUD_HOST_UNAVAILABLE' });
    expect((refusal as Error).message).toBe(
      "Couldn’t start the cloud agent: Unable to find image 'tau-host:latest' locally",
    );
  });

  /* Nest's generic status phrase is not a reason: every other refusal's `error`
   * reads "Conflict Exception", which says nothing the code did not. */
  it('does not append the generic status phrase to a refusal that carries no reason', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({ error: 'Conflict Exception', code: 'BUSY', statusCode: 409 }, { status: 409 }),
    );

    const refusal = await createRemoteHostSession(deviceAgent1, '1.0.0').catch((error: unknown) => error);

    expect((refusal as Error).message).not.toContain('Conflict Exception');
  });

  it('names an unknown code rather than hiding it', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ code: 'TEAPOT' }, { status: 418 }));

    const refusal = await createRemoteHostSession(deviceAgent1, '1.0.0').catch((error: unknown) => error);

    expect((refusal as Error).message).toContain('TEAPOT');
  });
});
