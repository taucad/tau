// @vitest-environment jsdom
/* eslint-disable @typescript-eslint/naming-convention -- `version_whole` is a Sentry tag name, filtered on by operators. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readCodeLoadWorkerTags, readCodeLoadWorkerTagsNow } from '#offline/code-load-tags.js';
import type { PageHide, WorkerContainer } from '#offline/code-load-tags.js';
import { versionStateCacheName, versionStateMessageType } from '#offline/pwa-messages.js';

/** The page's own build. */
const pageBuild = 1_792_730_113_029;

/** The port the page hands the worker, as the worker receives it. */
const portOf = (transfer: readonly Transferable[]): MessagePort => {
  const [port] = transfer;
  if (!(port instanceof MessagePort)) {
    throw new TypeError('The question carries no port.');
  }
  return port;
};

/** A controlling worker that answers the question on its port, as `service-worker.ts` does, or never. */
const controlledBy = (answer: ((port: MessagePort) => void) | undefined): WorkerContainer => ({
  controller: {
    postMessage: vi.fn((message: unknown, transfer: Transferable[]) => {
      expect(message).toStrictEqual({ type: versionStateMessageType });
      answer?.(portOf(transfer));
    }),
  },
});

/** A page that stays visible until `hide` is called. */
const visiblePage = (): PageHide & { hide: () => void } => {
  let hidden = false;
  const listeners = new Set<() => void>();
  return {
    isHidden: () => hidden,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    hide: () => {
      hidden = true;
      for (const listener of listeners) {
        listener();
      }
    },
  };
};

/** A read whose settling the test can see before awaiting it, so a read that keeps waiting fails on `settled`. */
const track = <T>(read: Promise<T>): { promise: Promise<T>; settled: () => boolean } => {
  let settled = false;
  const promise = (async () => {
    try {
      return await read;
    } finally {
      settled = true;
    }
  })();
  return { promise, settled: () => settled };
};

/** Lets every pending microtask run, the read’s chain of awaits included, on a zero-delay task far short of the wait. */
const flushPendingWork = async (): Promise<void> => {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
};

/** A browser with site storage blocked: reading `navigator.serviceWorker` throws. */
const blockServiceWorker = (): void => {
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    get: () => {
      throw new DOMException('The operation is insecure.', 'SecurityError');
    },
  });
};

const unblockServiceWorker = (): void => {
  Reflect.deleteProperty(navigator, 'serviceWorker');
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the service worker tags on a code-load failure (R7)', () => {
  it('should tag a page no worker controls as uncontrolled, its version unknown, asking nothing', async () => {
    const container: WorkerContainer = { controller: null };

    await expect(readCodeLoadWorkerTags({ container })).resolves.toStrictEqual({
      controlled: 'false',
      version_whole: 'unknown',
    });
  });

  it.each([
    [true, 'true'],
    [false, 'false'],
  ] as const)('should tag a controlled page with its own build’s worker’s answer, whole %s', async (whole, tag) => {
    const container = controlledBy((port) => {
      port.postMessage({ type: versionStateMessageType, whole, buildId: pageBuild });
    });

    await expect(readCodeLoadWorkerTags({ container, buildId: pageBuild })).resolves.toStrictEqual({
      controlled: 'true',
      version_whole: tag,
    });
  });

  it.each([true, false])(
    'should tag a page another build’s worker controls as other_build, never whole, whole %s',
    async (whole) => {
      const container = controlledBy((port) => {
        port.postMessage({ type: versionStateMessageType, whole, buildId: pageBuild + 1 });
      });

      await expect(readCodeLoadWorkerTags({ container, buildId: pageBuild })).resolves.toStrictEqual({
        controlled: 'true',
        version_whole: 'other_build',
      });
    },
  );

  it('should say unknown when the worker does not answer within the wait', async () => {
    vi.useFakeTimers();
    const container = controlledBy(undefined);
    const page = visiblePage();
    try {
      const reading = track(readCodeLoadWorkerTags({ container, buildId: pageBuild, hide: page, wait: 20 }));
      expect(container.controller?.postMessage).toHaveBeenCalledOnce();

      await vi.advanceTimersByTimeAsync(19);
      expect(reading.settled()).toBe(false);
      await vi.advanceTimersByTimeAsync(2);

      expect(reading.settled()).toBe(true);
      await expect(reading.promise).resolves.toStrictEqual({ controlled: 'true', version_whole: 'unknown' });
    } finally {
      // A read the wait failed to end stops on the hide, not on the next test's clock.
      page.hide();
      vi.useRealTimers();
    }
  });

  it.each([
    ['a whole that is not a boolean', { type: versionStateMessageType, whole: 'yes', buildId: pageBuild }],
    ['no build', { type: versionStateMessageType, whole: true }],
  ])('should say unknown for an answer that is not the worker’s: %s', async (_case, answer) => {
    const container = controlledBy((port) => {
      port.postMessage(answer);
    });
    const page = visiblePage();
    try {
      // A wait far past the test's own timeout: only the malformed answer can end the read, not the wait.
      const reading = track(readCodeLoadWorkerTags({ container, buildId: pageBuild, hide: page, wait: 60_000 }));
      // The answer arrives over a real MessagePort: poll, bounded, for the read to settle on it.
      await vi.waitFor(() => {
        expect(reading.settled()).toBe(true);
      });
      await expect(reading.promise).resolves.toStrictEqual({ controlled: 'true', version_whole: 'unknown' });
    } finally {
      // A read that ignored the answer stops on the hide, not on the wait.
      page.hide();
    }
  });

  it('should tag without asking when the report cannot wait', () => {
    const container = controlledBy(undefined);

    expect(readCodeLoadWorkerTagsNow(container)).toStrictEqual({ controlled: 'true', version_whole: 'unknown' });
    expect(container.controller?.postMessage).not.toHaveBeenCalled();
  });

  it('should tag a hidden page with what it knows now, asking nothing', async () => {
    const container = controlledBy(undefined);
    const page = visiblePage();
    page.hide();

    await expect(readCodeLoadWorkerTags({ container, buildId: pageBuild, hide: page })).resolves.toStrictEqual({
      controlled: 'true',
      version_whole: 'unknown',
    });
    expect(container.controller?.postMessage).not.toHaveBeenCalled();
  });

  it('should stop waiting for the worker when the page is hidden', async () => {
    const container = controlledBy(undefined);
    const page = visiblePage();

    // A wait far past the zero-delay flush: only the hide can settle the read before it.
    const reading = track(readCodeLoadWorkerTags({ container, buildId: pageBuild, hide: page, wait: 60_000 }));
    expect(container.controller?.postMessage).toHaveBeenCalledOnce();
    page.hide();
    await flushPendingWork();

    expect(reading.settled()).toBe(true);
    await expect(reading.promise).resolves.toStrictEqual({ controlled: 'true', version_whole: 'unknown' });
  });

  it('should stop waiting for the worker when the page goes, by default', async () => {
    const container = controlledBy(undefined);

    const reading = track(readCodeLoadWorkerTags({ container, buildId: pageBuild, wait: 60_000 }));
    expect(container.controller?.postMessage).toHaveBeenCalledOnce();
    globalThis.dispatchEvent(new Event('pagehide'));
    await flushPendingWork();

    expect(reading.settled()).toBe(true);
    await expect(reading.promise).resolves.toStrictEqual({ controlled: 'true', version_whole: 'unknown' });
  });

  it('should ask the worker once for failures that arrive while it answers', async () => {
    let asked: MessagePort | undefined;
    const container = controlledBy((port) => {
      asked = port;
    });

    const first = readCodeLoadWorkerTags({ container, buildId: pageBuild });
    const second = readCodeLoadWorkerTags({ container, buildId: pageBuild });
    asked?.postMessage({ type: versionStateMessageType, whole: true, buildId: pageBuild });

    const expected = { controlled: 'true', version_whole: 'true' };
    await expect(Promise.all([first, second])).resolves.toStrictEqual([expected, expected]);
    expect(container.controller?.postMessage).toHaveBeenCalledOnce();
  });

  it('should ask the worker that controls the page now, not wait for the answer of the one it replaced', async () => {
    let askedA: MessagePort | undefined;
    const controllerA = {
      postMessage: vi.fn((_message: unknown, transfer: Transferable[]) => {
        askedA = portOf(transfer);
      }),
    };
    const controllerB = {
      postMessage: vi.fn((_message: unknown, transfer: Transferable[]) => {
        portOf(transfer).postMessage({ type: versionStateMessageType, whole: false, buildId: pageBuild });
      }),
    };
    const container: { controller: WorkerContainer['controller'] } = { controller: controllerA };

    // A, the page's first worker, has not answered when `controllerchange` hands the page to B.
    // Waits far past the test's own timeout: only the answers can end them.
    const first = track(readCodeLoadWorkerTags({ container, buildId: pageBuild, wait: 60_000 }));
    container.controller = controllerB;
    const second = track(readCodeLoadWorkerTags({ container, buildId: pageBuild, wait: 60_000 }));
    const answerA = { type: versionStateMessageType, whole: true, buildId: pageBuild };
    try {
      // B answers over a real MessagePort: poll, bounded, for the read to settle on it.
      await vi.waitFor(() => {
        expect(second.settled()).toBe(true);
      });
      await expect(second.promise).resolves.toStrictEqual({ controlled: 'true', version_whole: 'false' });
      expect(first.settled()).toBe(false);
      expect(controllerB.postMessage).toHaveBeenCalledOnce();

      askedA?.postMessage(answerA);
      await vi.waitFor(() => {
        expect(first.settled()).toBe(true);
      });
      await expect(first.promise).resolves.toStrictEqual({ controlled: 'true', version_whole: 'true' });
    } finally {
      // A failed row leaves no read waiting on A: its answer ends it.
      askedA?.postMessage(answerA);
    }
  });

  it.each([true, false])(
    'should say unknown when the worker does not know its own build (0), whole %s',
    async (whole) => {
      const container = controlledBy((port) => {
        port.postMessage({ type: versionStateMessageType, whole, buildId: 0 });
      });

      await expect(readCodeLoadWorkerTags({ container, buildId: pageBuild })).resolves.toStrictEqual({
        controlled: 'true',
        version_whole: 'unknown',
      });
    },
  );

  it('should say unknown, asking nothing, when the page does not know its own build (0)', async () => {
    // A worker that does not know its own build either: `0` is unknown on both sides, never a match.
    const container = controlledBy((port) => {
      port.postMessage({ type: versionStateMessageType, whole: true, buildId: 0 });
    });

    await expect(readCodeLoadWorkerTags({ container, buildId: 0 })).resolves.toStrictEqual({
      controlled: 'true',
      version_whole: 'unknown',
    });
    expect(container.controller?.postMessage).not.toHaveBeenCalled();
  });

  it('should tag with what it knows now when no port can be opened to ask the worker', async () => {
    const container = controlledBy(undefined);
    vi.stubGlobal(
      'MessageChannel',
      vi.fn(function messageChannel() {
        throw new DOMException('Out of resources.', 'NotSupportedError');
      }),
    );

    await expect(readCodeLoadWorkerTags({ container, buildId: pageBuild })).resolves.toStrictEqual({
      controlled: 'true',
      version_whole: 'unknown',
    });
  });

  it('should tag a page whose service worker cannot be read (storage blocked) as uncontrolled', async () => {
    blockServiceWorker();
    try {
      expect(readCodeLoadWorkerTagsNow()).toStrictEqual({ controlled: 'false', version_whole: 'unknown' });
      await expect(readCodeLoadWorkerTags()).resolves.toStrictEqual({
        controlled: 'false',
        version_whole: 'unknown',
      });
    } finally {
      unblockServiceWorker();
    }
  });
});

describe('the tags while an update waits (OW9, M5)', () => {
  /** The version records with an `active` pointer and, when `whole`, its whole record. */
  const records = (active: number | undefined, whole: boolean) => {
    const origin = 'https://tau.new';
    const stored = new Map<string, Response>();
    if (active !== undefined) {
      stored.set(`${origin}/__tau/active`, new Response(String(active)));
      if (whole) {
        stored.set(`${origin}/__tau/whole/${String(active)}`, Response.json({ superseded: [] }));
      }
    }
    return {
      origin,
      caches: {
        has: async (name: string) => name === versionStateCacheName,
        open: async () => ({ match: async (key: string) => stored.get(key)?.clone() }),
      } as unknown as Pick<CacheStorage, 'has' | 'open'>,
    };
  };

  it.each([
    [pageBuild, true, 'true'],
    [pageBuild, false, 'false'],
    [pageBuild + 1, true, 'other_build'],
    [undefined, false, 'unknown'],
  ] as const)(
    'should read the tags from the version records and send no message, active %s whole %s',
    async (active, whole, tag) => {
      const postMessage = vi.fn();
      const waiting: Pick<ServiceWorkerRegistration, 'waiting'> = { waiting: new EventTarget() as ServiceWorker };
      const container: WorkerContainer = {
        controller: { postMessage },
        getRegistration: async () => waiting,
      };

      await expect(
        readCodeLoadWorkerTags({ container, buildId: pageBuild, records: records(active, whole) }),
      ).resolves.toStrictEqual({ controlled: 'true', version_whole: tag });
      expect(postMessage).not.toHaveBeenCalled();
    },
  );

  it('should read the tags from the version records with no code load, so no new failure reaches the recovery', async () => {
    // A records chunk that cannot load, as a stale deploy's would: the read must not depend on one.
    vi.resetModules();
    vi.doMock('#offline/version-records.js', () => {
      throw new TypeError('Failed to fetch dynamically imported module');
    });
    const failures: string[] = [];
    const note = (event: Event): void => {
      failures.push(event.type);
    };
    for (const type of ['vite:preloadError', 'unhandledrejection', 'error']) {
      globalThis.addEventListener(type, note);
    }
    try {
      const postMessage = vi.fn();
      const waiting: Pick<ServiceWorkerRegistration, 'waiting'> = { waiting: new EventTarget() as ServiceWorker };
      const container: WorkerContainer = { controller: { postMessage }, getRegistration: async () => waiting };

      await expect(
        readCodeLoadWorkerTags({ container, buildId: pageBuild, records: records(pageBuild, true) }),
      ).resolves.toStrictEqual({ controlled: 'true', version_whole: 'true' });
      await flushPendingWork();
      expect(postMessage).not.toHaveBeenCalled();
      expect(failures).toStrictEqual([]);
    } finally {
      for (const type of ['vite:preloadError', 'unhandledrejection', 'error']) {
        globalThis.removeEventListener(type, note);
      }
      vi.doUnmock('#offline/version-records.js');
    }
  });

  it('should say unknown and send no message when the version records cannot be read', async () => {
    const postMessage = vi.fn();
    const waiting: Pick<ServiceWorkerRegistration, 'waiting'> = { waiting: new EventTarget() as ServiceWorker };
    const container: WorkerContainer = { controller: { postMessage }, getRegistration: async () => waiting };
    const failing = {
      origin: 'https://tau.new',
      caches: {
        has: async () => true,
        open: async () => {
          throw new DOMException('The operation is insecure.', 'SecurityError');
        },
      } as unknown as Pick<CacheStorage, 'has' | 'open'>,
    };

    await expect(readCodeLoadWorkerTags({ container, buildId: pageBuild, records: failing })).resolves.toStrictEqual({
      controlled: 'true',
      version_whole: 'unknown',
    });
    expect(postMessage).not.toHaveBeenCalled();
  });

  it('should ask the worker as before when no update waits', async () => {
    const container: WorkerContainer = {
      ...controlledBy((port) => {
        port.postMessage({ type: versionStateMessageType, whole: true, buildId: pageBuild });
      }),
      // oxlint-disable-next-line unicorn/no-null -- the platform's value for an empty place.
      getRegistration: async () => ({ waiting: null }),
    };

    await expect(
      readCodeLoadWorkerTags({ container, buildId: pageBuild, records: records(pageBuild, false) }),
    ).resolves.toStrictEqual({ controlled: 'true', version_whole: 'true' });
  });
});
