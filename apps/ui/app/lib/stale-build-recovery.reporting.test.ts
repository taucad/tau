// @vitest-environment jsdom
/**
 * The page's stale-build recovery as it describes a code-load failure for the path without the SDK (R7): the real
 * recovery (`getPageRecovery`'s describer) and the real error reporting, with only the SDK's load failing.
 */
/* eslint-disable @typescript-eslint/naming-convention -- `version_whole` and `stale_build` are Sentry tag names. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as BuildIdentity from '#lib/build-identity.js';
import type { WorkerContainer } from '#offline/code-load-tags.js';
import { versionStateMessageType } from '#offline/pwa-messages.js';

const pageBuild = vi.hoisted(() => 1_792_730_113_029);
vi.mock('#environment.config.js', () => ({
  ENV: { SENTRY_DSN: 'https://public@o0.ingest.sentry.io/42', NODE_ENV: 'test' },
}));
vi.mock('#lib/build-identity.js', async (importOriginal) => ({
  ...(await importOriginal<typeof BuildIdentity>()),
  readBuildId: () => pageBuild,
}));

type Posted = { readonly tags?: Record<string, string> };

/** Every event posted without the SDK; the server names the page's own build. */
const stubNetwork = (): Posted[] => {
  const posted: Posted[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (String(url).includes('/health/build')) {
      return Response.json({ buildId: pageBuild });
    }
    // An envelope: its header, the item's header, then the event.
    const event = (typeof init?.body === 'string' ? init.body : '').split('\n')[2];
    posted.push(JSON.parse(event ?? '{}') as Posted);
    return new Response('{}');
  });
  return posted;
};

/** The port the page hands the worker, as the worker receives it. */
const portOf = (transfer: readonly Transferable[]): MessagePort => {
  const [port] = transfer;
  if (!(port instanceof MessagePort)) {
    throw new TypeError('The question carries no port.');
  }
  return port;
};

/** A worker of the page's own build controls the page and answers that its precache is whole. */
const controlledByWholeWorker = (): void => {
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      controller: {
        postMessage: (_message: unknown, transfer: Transferable[]) => {
          portOf(transfer).postMessage({ type: versionStateMessageType, whole: true, buildId: pageBuild });
        },
      },
    } satisfies WorkerContainer,
  });
};

const cleanups: Array<() => void> = [];

/** A fresh page whose SDK load failed, with the stale-build recovery installed. */
const load = async () => {
  vi.resetModules();
  vi.doMock('#lib/sentry.lib.js', async () => {
    // A chunk a deploy stopped serving: the lazy import of the SDK fails.
    throw new TypeError('Importing a module script failed.');
  });
  const skew = await import('#filesystem/build-skew.js');
  cleanups.push(skew.closeBuildSkewChannel);
  const reporter = await import('#lib/error-reporting.js');
  const { installStaleBuildRecovery } = await import('#lib/stale-build-recovery.js');
  await reporter.startErrorReporting();
  cleanups.push(installStaleBuildRecovery());
  return reporter;
};

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup();
  }
  Reflect.deleteProperty(navigator, 'serviceWorker');
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the recovery’s tags on a code-load failure sent without the SDK (R7)', () => {
  it('should tag it with what is known now on a hidden page: controlled, its version unknown', async () => {
    const posted = stubNetwork();
    controlledByWholeWorker();
    const reporter = await load();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');

    void reporter.reportUiError(new TypeError('Importing a module script failed.'));

    await vi.waitFor(() => {
      expect(posted).toHaveLength(1);
    });
    expect(posted[0]?.tags).toMatchObject({ controlled: 'true', version_whole: 'unknown' });
    expect(posted[0]?.tags?.['stale_build']).toBeTypeOf('string');
  });

  it('should tag it with the worker’s answer once settled on a visible page: controlled, its version whole', async () => {
    const posted = stubNetwork();
    controlledByWholeWorker();
    const reporter = await load();

    void reporter.reportUiError(new TypeError('Importing a module script failed.'));

    await vi.waitFor(() => {
      expect(posted).toHaveLength(1);
    });
    expect(posted[0]?.tags).toMatchObject({ controlled: 'true', version_whole: 'true' });
    expect(posted[0]?.tags?.['stale_build']).toBeTypeOf('string');
  });
});
