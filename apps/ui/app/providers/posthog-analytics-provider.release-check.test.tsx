// @vitest-environment jsdom
/** The analytics boundary admits the count of release checks with the decision for analytics, and with nothing else. */
import { MemoryRouter } from 'react-router';
import { act, render, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { PostHog } from 'posthog-js';
import { admittedAnalytics, PostHogAnalyticsProvider } from '#providers/posthog-analytics-provider.js';
import { recordReleaseCheck, releaseCheckEventName } from '#telemetry/release-check-telemetry.js';

const sdk = vi.hoisted((): { posthog: PostHog | undefined } => ({ posthog: undefined }));
vi.mock('posthog-js', () => sdk);
vi.mock('#lib/auth-client.js', () => ({ authClient: {} }));
vi.mock('@better-auth-ui/react', () => ({ useSession: () => ({ isPending: true }) }));
vi.mock('#lib/posthog.lib.js', () => ({ posthogConfig: { apiKey: 'test' }, clearPostHogStorage: vi.fn() }));

const options = {};
const tree = (isActive: boolean | undefined): React.JSX.Element => (
  <PostHogAnalyticsProvider isActive={isActive} options={options} isReplayEnabled={false}>
    <span />
  </PostHogAnalyticsProvider>
);

describe('the count of release checks follows the decision for analytics', () => {
  it('should send nothing before a yes, and nothing once it is withdrawn', async () => {
    const posthog = mock<PostHog>({ __loaded: true });
    posthog.has_opted_out_capturing.mockReturnValue(false);
    posthog.opt_out_capturing.mockImplementation(() => {
      posthog.has_opted_out_capturing.mockReturnValue(true);
    });
    sdk.posthog = posthog;
    const sent = (): number => posthog.capture.mock.calls.filter(([event]) => event === releaseCheckEventName).length;
    const check = { outcome: 'agrees', maxError: 0 } as const;

    const view = render(tree(undefined), { wrapper: MemoryRouter });
    recordReleaseCheck(admittedAnalytics, { source: 'drag', check });
    view.rerender(tree(false));
    recordReleaseCheck(admittedAnalytics, { source: 'drag', check });
    expect(sent()).toBe(0);

    await act(async () => {
      view.rerender(tree(true));
    });
    await waitFor(() => {
      recordReleaseCheck(admittedAnalytics, { source: 'drag', check });
      expect(sent()).toBe(1);
    });

    view.rerender(tree(false));
    recordReleaseCheck(admittedAnalytics, { source: 'drag', check });
    expect(sent()).toBe(1);
  });
});
