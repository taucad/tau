/* eslint-disable @typescript-eslint/naming-convention -- Sentry event and breadcrumb fields are SDK wire names. */
import { describe, expect, it, vi } from 'vitest';
import type { ErrorEvent } from '@sentry/react';
import * as Sentry from '@sentry/react';
import { GraphicsContextUnavailableError } from '@taucad/viewer/graphics/graphics-backend';
import { notePageHide, notePageShow } from '@taucad/ui-core/lib/page-visibility';
import { readCodeLoadWorkerTags } from '#offline/code-load-tags.js';
import type { StaleBuildTag } from '#lib/stale-build-recovery.js';
import {
  beforeSendSentryEvent,
  consoleBreadcrumbTextLimit,
  createBeforeSend,
  isUnhandledAbortRejection,
  scrubSelectorText,
  scrubSentryBreadcrumb,
  sentryIntegrations,
} from '#lib/sentry.lib.js';
import {
  automatedRunEnvironment,
  scrubSentryEvent,
  sentryEnvelopeUrl,
  sentryRelease,
  staleBuildFingerprint,
} from '#lib/sentry-event.lib.js';

const rejectionMechanism = 'auto.browser.global_handlers.onunhandledrejection';

/** The event the browser SDK builds for an unhandled rejection whose reason has no stack, as in TAU-UI-4. */
const rejectionEvent = (mechanism = rejectionMechanism): ErrorEvent => ({
  type: undefined,
  exception: {
    values: [
      {
        type: 'Error',
        value: 'AbortError: The operation was aborted.',
        mechanism: { type: mechanism, handled: false },
      },
    ],
  },
  tags: { 'DOMException.code': '20' },
});

const abort = new DOMException('The operation was aborted.', 'AbortError');

describe('isUnhandledAbortRejection', () => {
  it('matches an unhandled rejection whose reason is an AbortError DOMException', () => {
    expect(isUnhandledAbortRejection(rejectionEvent(), { originalException: abort })).toBe(true);
  });

  it('matches an unhandled rejection whose reason is an Error named AbortError', () => {
    const error = Object.assign(new Error('Aborted'), { name: 'AbortError' });
    expect(isUnhandledAbortRejection(rejectionEvent(), { originalException: error })).toBe(true);
  });

  it.each([
    ['an Error that mentions an abort', new Error('The operation was aborted.')],
    ['the string AbortError', 'AbortError'],
    ['a TimeoutError', new DOMException('Timed out', 'TimeoutError')],
  ])('keeps an unhandled rejection whose reason is %s', (_label, reason) => {
    expect(isUnhandledAbortRejection(rejectionEvent(), { originalException: reason })).toBe(false);
  });

  it.each(['generic', 'auto.browser.global_handlers.onerror'])(
    'keeps an AbortError reported through the %s mechanism',
    (mechanism) => {
      expect(isUnhandledAbortRejection(rejectionEvent(mechanism), { originalException: abort })).toBe(false);
    },
  );

  it('keeps an event without a hint', () => {
    expect(isUnhandledAbortRejection(rejectionEvent(), undefined)).toBe(false);
  });
});

describe('beforeSendSentryEvent', () => {
  it('drops an unhandled abort rejection', () => {
    expect(beforeSendSentryEvent(rejectionEvent(), { originalException: abort })).toBeNull();
  });

  it('groups a transient network failure apart at warning level', () => {
    const sent = beforeSendSentryEvent(rejectionEvent(), { originalException: new TypeError('Failed to fetch') });
    expect(sent?.level).toBe('warning');
    expect(sent?.fingerprint).toStrictEqual(['transient-network-failure']);
  });

  it('groups a browser without a WebGL 2 context apart at warning level, however the error was rebuilt', () => {
    const unavailable = new GraphicsContextUnavailableError({ cause: new TypeError('null context') });
    for (const failure of [unavailable, new Error('3D rendering failed', { cause: unavailable })]) {
      const sent = beforeSendSentryEvent(rejectionEvent(), { originalException: failure });
      expect(sent?.level).toBe('warning');
      expect(sent?.fingerprint).toStrictEqual(['graphics-context-unavailable']);
      // What a fresh canvas gets at that moment tells a code fault from a browser without WebGL.
      expect(sent?.contexts?.['tau.webgl']).toHaveProperty('probed', true);
      expect(sent?.contexts?.['tau.webgl']).toHaveProperty('freshCanvasWebGl2');
    }
  });

  it('scrubs and keeps any other event', () => {
    const event: ErrorEvent = { ...rejectionEvent(), user: { email: 'person@example.com' } };
    const sent = beforeSendSentryEvent(event, { originalException: new Error('boom') });
    expect(sent?.exception).toStrictEqual(rejectionEvent().exception);
    expect(sent?.user).toBeUndefined();
  });
});

describe('automatedRunEnvironment', () => {
  it('marks a deployment environment as an automated run once', () => {
    expect(automatedRunEnvironment('staging')).toBe('staging-e2e');
    expect(automatedRunEnvironment('staging-e2e')).toBe('staging-e2e');
    expect(automatedRunEnvironment(undefined)).toBeUndefined();
  });

  it('files an event from a browser under automation apart from real use', () => {
    vi.stubGlobal('navigator', { webdriver: true });
    expect(scrubSentryEvent({ type: undefined, environment: 'staging' }).environment).toBe('staging-e2e');
    vi.unstubAllGlobals();
    expect(scrubSentryEvent({ type: undefined, environment: 'staging' }).environment).toBe('staging');
  });
});

describe('scrubSentryEvent', () => {
  it('drops the query string, headers, cookies and user, and redacts invitation tokens', () => {
    const event: ErrorEvent = {
      type: undefined,
      message: 'failed at https://taucad.dev/invitations/abcDEF123',
      request: {
        url: 'https://taucad.dev/invitations/abcDEF123?code=secret',
        headers: { cookie: 'session=secret' },
        cookies: { session: 'secret' },
      },
      user: { email: 'person@example.com' },
    };

    const scrubbed = scrubSentryEvent(event);

    expect(scrubbed.request).toStrictEqual({ url: 'https://taucad.dev/invitations/[redacted]' });
    expect(scrubbed.user).toBeUndefined();
    expect(scrubbed.message).toBe('failed at https://taucad.dev/invitations/[redacted]');
    expect(JSON.stringify(scrubbed)).not.toMatch(/secret|abcDEF123|person@example\.com/u);
  });
});

describe('scrubSentryEvent context (SB1)', () => {
  it('keeps only the User-Agent header, so Sentry derives browser, OS and device', () => {
    const scrubbed = scrubSentryEvent({
      type: undefined,
      request: {
        url: 'https://taucad.dev/projects',
        headers: {
          'User-Agent': 'Mozilla/5.0 Test',
          Referer: 'https://taucad.dev/?token=secret',
          Authorization: 'secret',
        },
      },
    });

    expect(scrubbed.request).toStrictEqual({
      url: 'https://taucad.dev/projects',
      headers: { 'User-Agent': 'Mozilla/5.0 Test' },
    });
  });

  it('keeps only the opaque user id: no email, name, username or IP', () => {
    const scrubbed = scrubSentryEvent({
      type: undefined,
      user: { id: 'usr_opaque123', email: 'person@example.com', username: 'person', ip_address: '198.51.100.2' },
    });

    expect(scrubbed.user).toStrictEqual({ id: 'usr_opaque123' });
  });
});

describe('scrubSentryBreadcrumb', () => {
  it('drops element text from a click breadcrumb but keeps the selector (principle 6)', () => {
    const breadcrumb = scrubSentryBreadcrumb({
      category: 'ui.click',
      message: 'body > div.panel > button#delete[aria-label="Delete My Secret Project"][title=\'part.scad\']',
    });

    expect(breadcrumb.message).toBe('body > div.panel > button#delete[aria-label][title]');
  });

  it('leaves a selector without quoted text unchanged', () => {
    expect(scrubSelectorText('div.toolbar > button.icon')).toBe('div.toolbar > button.icon');
  });

  it('scrubs navigation and fetch URLs', () => {
    const breadcrumb = scrubSentryBreadcrumb({
      category: 'navigation',
      data: { from: '/invitations/abcDEF123', to: '/auth/verify?token=secret', status_code: 200 },
    });

    expect(breadcrumb.data).toStrictEqual({ from: '/invitations/[redacted]', to: '/auth/verify', status_code: 200 });
  });

  it('leaves a breadcrumb without data alone', () => {
    expect(scrubSentryBreadcrumb({ message: 'click' })).toStrictEqual({ message: 'click' });
  });

  /* D-UI-31: the SDK keeps the last 100 breadcrumbs, and a console breadcrumb
   * held every logged argument by reference: a logged mesh or file kept alive. */
  it('keeps bounded text, never the logged values, for a console breadcrumb', () => {
    const logged = { mesh: new Float32Array(1024) };
    const breadcrumb = scrubSentryBreadcrumb({
      category: 'console',
      level: 'log',
      message: 'x'.repeat(consoleBreadcrumbTextLimit * 4),
      data: {
        logger: 'console',
        arguments: ['y'.repeat(consoleBreadcrumbTextLimit * 4), logged, new Error('boom'), 42],
      },
    });

    const values = breadcrumb.data?.['arguments'] as unknown[];
    expect(values.every((value) => typeof value === 'string')).toBe(true);
    expect(values).not.toContain(logged);
    expect(values[2]).toBe('Error');
    expect(values[3]).toBe('42');
    expect(values.every((value) => (value as string).length <= consoleBreadcrumbTextLimit + 1)).toBe(true);
    expect(breadcrumb.message?.length).toBeLessThanOrEqual(consoleBreadcrumbTextLimit + 1);
    expect(breadcrumb.data?.['logger']).toBe('console');
  });

  /* TPI-5: an engine message can quote what failed to parse (`JSON.parse` quotes about ten characters of it), and
   * the SDK joins the raw arguments into the breadcrumb's message. */
  it('keeps a logged error name, never its message, in the arguments or the message', () => {
    const error = new SyntaxError('Unexpected token \'Z\', "Zq7xK3 {"i"... is not valid JSON');
    const breadcrumb = scrubSentryBreadcrumb({
      category: 'console',
      level: 'error',
      message: `${error.name}: ${error.message} in ChatPart`,
      data: { logger: 'console', arguments: [error, 'in ChatPart'] },
    });

    expect(breadcrumb.data?.['arguments']).toStrictEqual(['SyntaxError', 'in ChatPart']);
    expect(breadcrumb.message).toBe('SyntaxError in ChatPart');
  });
});

/** The event the browser SDK builds for TAU-UI-6: a route boundary's capture of a stackless WebKit import failure. */
const moduleImportEvent = (): ErrorEvent => ({
  type: undefined,
  exception: {
    values: [
      { type: 'TypeError', value: 'Importing a module script failed.', mechanism: { type: 'generic', handled: true } },
    ],
  },
  request: { url: 'https://taucad.dev/w/home/ak47-receiver-curves?tab=chat' },
});

const moduleImportFailure = new TypeError('Importing a module script failed.');

/** The events a Sentry client started with `beforeSend` hands its transport. */
const startSentry = (beforeSend: ReturnType<typeof createBeforeSend>): ErrorEvent[] => {
  const sent: ErrorEvent[] = [];
  Sentry.init({
    dsn: 'https://public@o0.ingest.sentry.io/0',
    defaultIntegrations: false,
    transport: () => ({
      send: async (envelope) => {
        sent.push((envelope as [unknown, Array<[{ type: string }, ErrorEvent]>])[1][0]![1]);
        return {};
      },
      flush: async () => true,
    }),
    beforeSend,
  });
  return sent;
};

describe('createBeforeSend', () => {
  it('should keep a module import failure a deploy explains, tagged and grouped apart at level info', async () => {
    const describeFailure = vi.fn(async (_failure: unknown): Promise<StaleBuildTag> => 'superseded');
    const beforeSend = createBeforeSend(describeFailure);

    const sent = await beforeSend(moduleImportEvent(), { originalException: moduleImportFailure });

    expect(sent?.tags).toMatchObject({ stale_build: 'superseded' });
    expect(sent?.level).toBe('info');
    expect(sent?.fingerprint).toStrictEqual([...staleBuildFingerprint]);
    expect(describeFailure).toHaveBeenCalledExactlyOnceWith(moduleImportFailure);
  });

  it.each<StaleBuildTag>(['current', 'unknown'])(
    'should keep a module import failure tagged %s in its usual group, scrubbed',
    async (tag) => {
      const beforeSend = createBeforeSend(async () => tag);

      const sent = await beforeSend(moduleImportEvent(), { originalException: moduleImportFailure });

      expect(sent?.tags).toMatchObject({ stale_build: tag });
      expect(sent?.fingerprint).toBeUndefined();
      expect(sent?.exception).toStrictEqual(moduleImportEvent().exception);
      expect(sent?.request).toStrictEqual({ url: 'https://taucad.dev/w/home/ak47-receiver-curves' });
    },
  );

  it('should deliver a superseded chunk failure to the transport once, tagged, and never again', async () => {
    const sent: unknown[] = [];
    Sentry.init({
      dsn: 'https://public@o0.ingest.sentry.io/0',
      defaultIntegrations: false,
      transport: () => ({
        send: async (envelope) => {
          sent.push(envelope);
          return {};
        },
        flush: async () => true,
      }),
      beforeSend: createBeforeSend(async () => 'superseded'),
    });
    try {
      const failure = new TypeError('Importing a module script failed.');

      Sentry.captureException(failure);
      // A second capture of the same error, as a re-report after the fact would be, is discarded by Sentry.
      Sentry.captureException(failure);
      await Sentry.flush(1000);

      const events = sent.map((envelope) => (envelope as [unknown, Array<[{ type: string }, ErrorEvent]>])[1][0]);
      expect(events).toHaveLength(1);
      expect(events[0]?.[1].tags).toMatchObject({ stale_build: 'superseded' });
      expect(events[0]?.[1].level).toBe('info');
    } finally {
      await Sentry.close();
    }
  });

  it('should deliver a failure without the worker’s answer once the page is hidden while it waits (R7)', async () => {
    // A worker that controls the page and never answers, asked with a wait far past the test's own timeout: only the
    // page's hide can end it.
    const postMessage = vi.fn();
    const sent = startSentry(
      createBeforeSend(
        async () => 'undecided',
        async () => readCodeLoadWorkerTags({ container: { controller: { postMessage } }, wait: 60_000 }),
      ),
    );
    try {
      Sentry.captureException(new TypeError('Importing a module script failed.'));
      await vi.waitFor(() => {
        expect(postMessage).toHaveBeenCalledOnce();
      });
      expect(sent).toHaveLength(0);

      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      notePageHide(false);
      globalThis.dispatchEvent(new Event('pagehide'));

      await vi.waitFor(() => {
        expect(sent).toHaveLength(1);
      });
      expect(sent[0]?.tags).toMatchObject({ controlled: 'true', version_whole: 'unknown', stale_build: 'undecided' });
    } finally {
      notePageShow();
      vi.restoreAllMocks();
      // Bounded: an unbounded close waits for the event a regression holds, past the test's own timeout.
      await Sentry.close(1000);
    }
  });

  it('should deliver a failure on a page whose service worker cannot be read (storage blocked), uncontrolled (R7)', async () => {
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      get: () => {
        throw new DOMException('The operation is insecure.', 'SecurityError');
      },
    });
    const sent = startSentry(createBeforeSend(async () => 'current'));
    try {
      Sentry.captureException(new TypeError('Importing a module script failed.'));
      await Sentry.flush(1000);

      expect(sent).toHaveLength(1);
      expect(sent[0]?.tags).toMatchObject({ controlled: 'false', version_whole: 'unknown', stale_build: 'current' });
    } finally {
      Reflect.deleteProperty(navigator, 'serviceWorker');
      await Sentry.close(1000);
    }
  });

  it('should tag a module import failure with the page’s service worker (R7)', async () => {
    const beforeSend = createBeforeSend(
      async () => 'current',
      async () => ({ controlled: 'true', version_whole: 'false' }),
    );

    const sent = await beforeSend(moduleImportEvent(), { originalException: moduleImportFailure });

    expect(sent?.tags).toMatchObject({ stale_build: 'current', controlled: 'true', version_whole: 'false' });
  });

  it('should not probe the server for any other error', () => {
    const decide = vi.fn(async (_failure: unknown): Promise<StaleBuildTag> => 'superseded');

    const describeWorker = vi.fn(async () => ({ controlled: 'true', version_whole: 'true' }) as const);
    const sent = createBeforeSend(decide, describeWorker)(rejectionEvent('generic'), {
      originalException: new Error('boom'),
    });

    expect(sent).not.toBeInstanceOf(Promise);
    expect(decide).not.toHaveBeenCalled();
    expect(describeWorker).not.toHaveBeenCalled();
  });
});

describe('sentryEnvelopeUrl', () => {
  it("should post to the DSN's envelope endpoint, as the SDK does", () => {
    expect(sentryEnvelopeUrl('https://public@o0.ingest.us.sentry.io/42')).toBe(
      'https://o0.ingest.us.sentry.io/api/42/envelope/?sentry_version=7&sentry_key=public',
    );
    expect(sentryEnvelopeUrl('https://public@sentry.example.com/relay/7')).toBe(
      'https://sentry.example.com/relay/api/7/envelope/?sentry_version=7&sentry_key=public',
    );
  });

  it('should refuse a DSN that does not parse or names no key', () => {
    expect(sentryEnvelopeUrl('not a dsn')).toBeUndefined();
    expect(sentryEnvelopeUrl('https://o0.ingest.sentry.io/42')).toBeUndefined();
  });
});

describe('sentryRelease', () => {
  it('should name the deploy an event came from by its build id', () => {
    expect(sentryRelease(1_792_730_113_029)).toBe('tau-ui@1792730113029');
  });

  it('should leave the release unset for a bundle without a build id', () => {
    expect(sentryRelease(0)).toBeUndefined();
  });
});

describe('sentryIntegrations', () => {
  it('should count one release-health session per page load, replacing the default per-navigation one', () => {
    const defaults = Sentry.getDefaultIntegrations({});
    expect(defaults.some((integration) => integration.name === 'BrowserSession')).toBe(true);

    const integrations = sentryIntegrations(defaults);

    expect(integrations.filter((integration) => integration.name === 'BrowserSession')).toHaveLength(1);
    expect(integrations.at(-1)?.name).toBe('BrowserSession');
    expect(integrations).toHaveLength(defaults.length);
  });

  it('should keep the same session across a client-side navigation', async () => {
    Sentry.init({
      dsn: 'https://public@o0.ingest.sentry.io/0',
      release: 'test',
      defaultIntegrations: false,
      integrations: sentryIntegrations([]),
      transport: () => ({ send: async () => ({}), flush: async () => true }),
    });
    try {
      const before = Sentry.getIsolationScope().getSession()?.sid;
      expect(before).toBeDefined();

      globalThis.history.pushState({}, '', '/elsewhere');

      expect(Sentry.getIsolationScope().getSession()?.sid).toBe(before);
    } finally {
      // The session lives on the isolation scope, which outlives the client: end it, or the next client sends it.
      Sentry.endSession();
      await Sentry.close();
    }
  });
});
