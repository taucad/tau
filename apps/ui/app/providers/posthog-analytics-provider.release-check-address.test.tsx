// @vitest-environment jsdom
/* eslint-disable @typescript-eslint/naming-convention -- PostHog and environment APIs use snake/constant case. */
/**
 * What the count of release checks looks like on the wire: the installed PostHog SDK adds the page's address to every
 * event, which names the workspace and the project, and both hosts' options take it out of this one. Transport is
 * stubbed, so nothing leaves the process.
 */
import type { CaptureResult, PostHog } from 'posthog-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { desktopPosthogOptions } from '#lib/posthog.lib.js';
import { webPosthogOptions } from '#lib/web-posthog.lib.js';
import { requestUrl, restoreSdkPlatform, stubSdkPlatform } from '#providers/posthog-sdk.test-utils.js';
import { recordReleaseCheck, releaseCheckEventName } from '#telemetry/release-check-telemetry.js';

vi.mock('#environment.config.js', () => ({
  ENV: {
    POSTHOG_API_HOST: 'https://posthog.example.invalid',
    POSTHOG_CLIENT_KEY: 'phc_test_key',
    POSTHOG_UI_HOST: 'https://posthog.example.invalid',
  },
}));
vi.mock('#lib/cookie-consent.lib.js', () => ({ readConsentStatus: () => 'accepted' }));

// Transform the SDK once, outside any hook's timeout; each test evaluates its own copy below.
await import('posthog-js');

const project = 'secret-bracket';
const workspace = 'acme-workspace';

/** The bodies of the events this test's SDK instance sent. */
let bodies: string[];
let posthog: PostHog;

beforeEach(async () => {
  const sent: string[] = [];
  bodies = sent;
  stubSdkPlatform({
    fetch: async (input, init) => {
      if (requestUrl(input).endsWith('/e/')) {
        sent.push(await new Response(init?.body).text());
      }
      return new Response('{}', { status: 200 });
    },
    sendBeacon: () => true,
  });
  ({ posthog } = await import('posthog-js'));
  history.replaceState(null, '', `/w/${workspace}/${project}?file=${project}.ts`);
  document.title = project;
  // A project opened in a new tab has this app's own page for its referrer.
  vi.spyOn(document, 'referrer', 'get').mockReturnValue(`${location.origin}/w/${workspace}/${project}`);
});

afterEach(() => {
  restoreSdkPlatform(posthog);
  document.title = '';
});

/** The one event of a name that was sent, as its body says it. */
const sentEvent = async (name: string): Promise<CaptureResult> =>
  vi.waitFor(
    () => {
      const events = bodies.flatMap((body) => (JSON.parse(body) as { batch: CaptureResult[] }).batch);
      const found = events.filter(({ event }) => event === name);
      expect(found).toHaveLength(1);
      return found[0]!;
    },
    { timeout: 10_000 },
  );

describe('the count of release checks names no project', () => {
  it.each([
    ['web', webPosthogOptions],
    ['desktop', desktopPosthogOptions],
  ])('should send no address of the page from the %s host, whatever the SDK adds', async (_host, optionsOf) => {
    posthog.init('phc_test_key', {
      ...optionsOf(),
      disable_compression: true,
      // The first event of a person also carries where the person began.
      capture_pageview: false,
      person_profiles: 'always',
    });
    recordReleaseCheck(
      {
        capture: (event, properties) => {
          posthog.capture(event, properties);
        },
      },
      { source: 'drag', check: { outcome: 'agrees', maxError: 0 } },
    );
    const sent = await sentEvent(releaseCheckEventName);
    expect(sent.properties).toMatchObject({ outcome: 'agrees', source: 'drag', token: 'phc_test_key' });
    expect(sent.$set_once).toBeDefined();
    expect(JSON.stringify(sent)).not.toContain(project);
    expect(JSON.stringify(sent)).not.toContain(workspace);

    // The SDK does add them, and every other event keeps them.
    posthog.capture('another_event');
    const other = await sentEvent('another_event');
    for (const field of [
      '$current_url',
      '$pathname',
      '$referrer',
      '$session_entry_url',
      '$session_entry_pathname',
      '$session_entry_referrer',
    ]) {
      expect(other.properties[field], field).toContain(project);
      expect(sent.properties, field).not.toHaveProperty(field);
    }
  });
});
/* eslint-enable @typescript-eslint/naming-convention -- restore test naming rules. */
