// @vitest-environment jsdom
import { MemoryRouter } from 'react-router';
import { render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { PostHog, PostHogConfig } from 'posthog-js';
import { readFeatureState } from '#flags/feature-flags.js';
import {
  connectRemoteFlags,
  disconnectRemoteFlags,
  readRemoteFlagStatus,
  subscribeRemoteFlags,
} from '#flags/remote-flags.js';
import { clearPostHogStorage } from '#lib/posthog.lib.js';
import { PostHogAnalyticsProvider } from '#providers/posthog-analytics-provider.js';

const sdk = vi.hoisted(() => ({ loadsOnInit: false, current: undefined as unknown }));
/* One client for the file: the provider keeps the first SDK module it loads. */
const client = mock<PostHog>({ __loaded: false });
client.init.mockImplementation(() => {
  (client as { __loaded: boolean }).__loaded = sdk.loadsOnInit;
  return client;
});
client.onFeatureFlags.mockReturnValue(() => undefined);
Object.defineProperty(client, 'featureFlags', { value: { getFlagVariants: () => ({ onboarding: true }) } });
client.has_opted_out_capturing.mockReturnValue(false);
sdk.current = client;
vi.mock('posthog-js', () => ({
  get posthog() {
    return sdk.current;
  },
}));
vi.mock('#lib/auth-client.js', () => ({ authClient: {} }));
vi.mock('@better-auth-ui/react', () => ({ useSession: () => ({ isPending: true }) }));
vi.mock('#lib/posthog.lib.js', () => ({
  posthogConfig: { apiKey: 'test' },
  clearPostHogStorage: vi.fn(),
}));

const options = {};

afterEach(() => {
  disconnectRemoteFlags();
});

/*
 * H2: an admitted SDK that does not initialise (posthog-js leaves `__loaded` false, as `init('')` does) never calls
 * `onFeatureFlags` back, so following it would leave the flag status pending for the life of the page.
 */
describe('flag status on admission', () => {
  it.each([
    ['absent when the SDK did not initialise', false, 'absent'],
    ['pending until PostHog answers when it did', true, 'pending'],
  ] as const)('is %s', async (_label, loadsOnInit, expected) => {
    sdk.loadsOnInit = loadsOnInit;
    (client as { __loaded: boolean }).__loaded = false;
    client.onFeatureFlags.mockClear();
    const view = render(
      <PostHogAnalyticsProvider isActive options={options} isReplayEnabled={false}>
        <span />
      </PostHogAnalyticsProvider>,
      { wrapper: MemoryRouter },
    );
    await waitFor(() => {
      expect(client.init).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(readRemoteFlagStatus()).toBe(expected);
    });
    expect(client.onFeatureFlags).toHaveBeenCalledTimes(loadsOnInit ? 1 : 0);
    view.unmount();
  });
});

/*
 * F2c: releasing the client is not a decision. An effect re-run or a remount while analytics stay admitted must never
 * make a PostHog-backed flag read off, and a host that has not read its decision yet decides nothing.
 */
describe('flag state across re-runs and remounts', () => {
  const answerAtOnce = (): void => {
    client.onFeatureFlags.mockImplementation((listener) => {
      listener(['onboarding'], { onboarding: true }, { errorsLoading: false });
      return () => undefined;
    });
  };

  it('never reads onboarding off when the admission effect re-runs or the boundary remounts', async () => {
    sdk.loadsOnInit = true;
    (client as { __loaded: boolean }).__loaded = false;
    answerAtOnce();
    const boundary = (key: string, sdkOptions: Partial<PostHogConfig>): React.JSX.Element => (
      <MemoryRouter>
        <PostHogAnalyticsProvider key={key} isActive options={sdkOptions} isReplayEnabled={false}>
          <span />
        </PostHogAnalyticsProvider>
      </MemoryRouter>
    );
    const view = render(boundary('a', options));
    await waitFor(() => {
      expect(readFeatureState('onboarding')).toBe('on');
    });
    const seen: string[] = [];
    const unsubscribe = subscribeRemoteFlags(() => {
      seen.push(readFeatureState('onboarding'));
    });
    const followedBefore = client.onFeatureFlags.mock.calls.length;

    view.rerender(boundary('a', {}));
    view.rerender(boundary('b', {}));
    // The remounted boundary follows the client again.
    await waitFor(() => {
      expect(client.onFeatureFlags.mock.calls.length).toBeGreaterThan(followedBefore);
    });

    unsubscribe();
    expect(seen).not.toContain('off');
    expect(readFeatureState('onboarding')).toBe('on');
    view.unmount();
    client.onFeatureFlags.mockReset();
    client.onFeatureFlags.mockReturnValue(() => undefined);
  });

  it('decides nothing while the host has not read its decision', () => {
    connectRemoteFlags({ onFeatureFlags: () => undefined });
    vi.mocked(clearPostHogStorage).mockClear();

    const view = render(
      <PostHogAnalyticsProvider isActive={undefined} options={options} isReplayEnabled={false}>
        <span />
      </PostHogAnalyticsProvider>,
      { wrapper: MemoryRouter },
    );

    expect(readRemoteFlagStatus()).toBe('pending');
    expect(clearPostHogStorage).not.toHaveBeenCalled();
    view.unmount();
  });
});
