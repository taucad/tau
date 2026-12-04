// oxlint-disable-next-line import/no-unassigned-import -- Side-effect import to polyfill IndexedDB for the trust table.
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryProvider } from '#backend/memory-provider.js';
import { tauPathPolicy } from '#path-registry.js';
import { exactPathKey } from '#backend/trust-table.js';
import { engineOf, trustEnabled, trustEngines } from '#backend/trust-switch.js';
import type { TrustEngine, TrustMode } from '#backend/trust-switch.js';
import { ChangeEventBus } from '#change-event-bus.js';
import { MountTable } from '#mount-table.js';
import { ProviderRegistry } from '#provider-registry.js';
import { ResourceQueue } from '#resource-queue.js';
import { WorkspaceFileService } from '#workspace-file-service.js';
import { bindSeeded, chromiumUserAgent, newSeededTable, seedTrustReader } from '#testing/trust-rows.js';

/*
 * STO-25 E1b-2: the trust switch (Tau Brain `runs/e1b/plan.md`, "The trust switch"). Enabled = option `on` AND the
 * engine table AND registration trusted AND Web Locks present; with any one false the view's trust methods are
 * `undefined` and revisions runs today's path (ruling 1).
 */

const userAgents: Readonly<Record<string, readonly [string, TrustEngine]>> = {
  chrome: [chromiumUserAgent, 'blink'],
  edge: [`${chromiumUserAgent} Edg/131.0.0.0`, 'blink'],
  opera: [`${chromiumUserAgent} OPR/115.0.0.0`, 'blink'],
  /* Brave sends Chrome's own user agent. */
  brave: [chromiumUserAgent, 'blink'],
  headless: [
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36',
    'blink',
  ],
  firefox: ['Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0', 'gecko'],
  safari: [
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
    'webkit',
  ],
  iosChrome: [
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1',
    'webkit',
  ],
  iosFirefox: [
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/133.0 Mobile/15E148 Safari/605.1.15',
    'webkit',
  ],
  node: ['Node.js/24', 'unknown'],
};

const modes: readonly TrustMode[] = ['off', 'on'];
const engines = Object.keys(trustEngines) as TrustEngine[];
const booleans = [false, true] as const;

/** Every combination of the four inputs, with whether the switch must be on. */
const matrix = modes.flatMap((mode) =>
  engines.flatMap((engine) =>
    booleans.flatMap((registered) =>
      booleans.map((webLocks) => ({
        mode,
        engine,
        registered,
        webLocks,
        on: mode === 'on' && engine === 'blink' && registered && webLocks,
      })),
    ),
  ),
);

const userAgentOf = (engine: TrustEngine): string | undefined =>
  Object.values(userAgents).find(([, named]) => named === engine)?.[0];

let restore: () => void = () => undefined;

afterEach(() => {
  restore();
  restore = () => undefined;
});

describe('the trust switch', () => {
  it('names each engine from its user agent, Blink for the whole Chromium family (ruling 13)', () => {
    for (const [userAgent, engine] of Object.values(userAgents)) {
      expect(engineOf(userAgent)).toBe(engine);
    }
    expect(engineOf(undefined)).toBe('unknown');
    expect(engineOf('')).toBe('unknown');
  });

  it.each(matrix)(
    'is $on for mode $mode, engine $engine, registered $registered, Web Locks $webLocks',
    ({ mode, engine, registered, webLocks, on }) => {
      expect(trustEnabled({ mode, engine, registered, webLocks })).toBe(on);
    },
  );

  it.each(matrix)(
    'a view offers its trust methods only when on: $on for mode $mode, engine $engine, registered $registered, Web Locks $webLocks',
    async ({ mode, engine, registered, webLocks, on }) => {
      restore = seedTrustReader({ userAgent: userAgentOf(engine), webLocks });
      const storage = new MemoryProvider();
      const { table } = await newSeededTable();
      /* A realm whose registration was not trusted is bound without the table, as `OPFSProvider` binds it. */
      bindSeeded(storage, {
        ...(registered ? { table } : {}),
        realm: 'realm-switch',
        key: exactPathKey,
        layout: 'project-directories',
        policy: tauPathPolicy,
        storageRootKey: 'memory:switch',
      });
      const mountTable = new MountTable();
      mountTable.mount('/proj', storage, {
        class: 'authored',
        backend: 'memory',
        storageRootKey: 'memory:switch',
        providerBasePath: 'proj',
      });
      const service = new WorkspaceFileService({
        providerRegistry: new ProviderRegistry({
          databasePrefix: `tau-trust-switch-${engine}`,
        }),
        resourceQueue: new ResourceQueue(),
        eventBus: new ChangeEventBus(),
        mountTable,
        policy: tauPathPolicy,
        trust: mode,
      });
      try {
        expect(service.trust).toBe(mode);
        for (const view of [
          service.createRootedFileSystem('/proj'),
          service.createRootedFileSystem('/proj', undefined, {
            placeholders: 'raw',
          }),
        ]) {
          for (const member of [view.trustedEntries, view.measure, view.answered, view.keepAnswered, view.flagged]) {
            expect(member !== undefined).toBe(on);
          }
        }
      } finally {
        service.dispose();
      }
    },
  );

  it('defaults to off', async () => {
    const service = new WorkspaceFileService({
      providerRegistry: new ProviderRegistry({
        databasePrefix: 'tau-trust-switch-default',
      }),
      resourceQueue: new ResourceQueue(),
      eventBus: new ChangeEventBus(),
      mountTable: new MountTable(),
    });
    try {
      expect(service.trust).toBe('off');
    } finally {
      service.dispose();
    }
  });
});
