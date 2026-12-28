// @vitest-environment jsdom
/**
 * The analytics boundary hands the offline telemetry its decision (offline PWA blueprint revision 7, OW9 item 4):
 * `admitted`, with its capture, once the SDK has loaded; `declined` when inactive; `undecided` in its cleanup, which is
 * not a decision; and nothing while the host has not read its decision.
 */
import { MemoryRouter } from 'react-router';
import { act, render, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { PostHog } from 'posthog-js';
import { PostHogAnalyticsProvider } from '#providers/posthog-analytics-provider.js';
import { readOfflineCapture, subscribeOfflineCapture } from '#telemetry/offline-capture.js';

const pending = vi.hoisted(() => {
  let resolveModule: (value: { posthog: PostHog }) => void = () => undefined;
  const promise = new Promise<{ posthog: PostHog }>((resolve) => {
    resolveModule = resolve;
  });
  return { promise, resolve: resolveModule };
});
vi.mock('posthog-js', async () => pending.promise);
vi.mock('#lib/auth-client.js', () => ({ authClient: {} }));
vi.mock('@better-auth-ui/react', () => ({ useSession: () => ({ isPending: true }) }));
vi.mock('#lib/posthog.lib.js', () => ({
  posthogConfig: { apiKey: 'test' },
  clearPostHogStorage: vi.fn(),
}));

const options = {};
const tree = (isActive: boolean | undefined): React.JSX.Element => (
  <PostHogAnalyticsProvider isActive={isActive} options={options} isReplayEnabled={false}>
    <span />
  </PostHogAnalyticsProvider>
);

describe('the offline telemetry’s decision (OW9)', () => {
  it('should be undecided until the SDK loads, admitted with the capture, undecided on cleanup, declined when inactive', async () => {
    const seen: string[] = [];
    const unsubscribe = subscribeOfflineCapture((state) => {
      seen.push(state.decision);
    });
    const view = render(tree(undefined), { wrapper: MemoryRouter });
    expect(readOfflineCapture().decision).toBe('undecided');
    expect(seen).toStrictEqual([]);

    // Consent given while the SDK still loads: no decision yet.
    view.rerender(tree(true));
    expect(readOfflineCapture().decision).toBe('undecided');

    const sdk = mock<PostHog>({ __loaded: true });
    sdk.has_opted_out_capturing.mockReturnValue(false);
    await act(async () => {
      pending.resolve({ posthog: sdk });
    });
    await waitFor(() => {
      expect(readOfflineCapture().decision).toBe('admitted');
    });
    const admitted = readOfflineCapture();
    expect(admitted.capture?.('offline_state', { state: 'whole' })).toBe(true);
    expect(sdk.capture).toHaveBeenCalledWith('offline_state', { state: 'whole' });

    view.rerender(tree(false));
    expect(seen.slice(-2)).toStrictEqual(['undecided', 'declined']);
    expect(readOfflineCapture().decision).toBe('declined');

    view.rerender(tree(true));
    await waitFor(() => {
      expect(readOfflineCapture().decision).toBe('admitted');
    });
    view.unmount();
    expect(readOfflineCapture().decision).toBe('undecided');
    unsubscribe();
  });
});
