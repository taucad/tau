// @vitest-environment jsdom

// oxlint-disable-next-line import/no-unassigned-import -- registers DOM matchers for this test module
import '@testing-library/jest-dom/vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import WorkspaceProjectRoute from '#routes/w.$workspace.$project/route.js';
import { codeNotOnDeviceCopy } from '#lib/offline-copy.js';

const pending = vi.hoisted(() => {
  const module = Promise.withResolvers<never>();
  return { ...module, recover: vi.fn(), reload: vi.fn(), resolving: false };
});
vi.mock('#routes/w.$workspace.$project/project-live-sessions.js', async () => pending.promise);
vi.mock('#lib/stale-build-recovery.js', () => ({ recoverFromCaughtError: pending.recover }));
vi.mock('#routes/w.$workspace.$project/project-route.js', () => ({
  ProjectRouteProviders: ({ children }: { readonly children: React.JSX.Element }) => children,
  projectRouteHandle: {},
}));
vi.mock('#routes/w.$workspace.$project/project-route-state.js', () => ({
  useProjectRouteState: () => (pending.resolving ? { kind: 'resolving' } : undefined),
}));
vi.mock('#routes/w.$workspace.$project/project-route-notices.js', () => ({
  ProjectRouteNotice: () => <p>Resolving the requested project</p>,
}));
vi.mock('#routes/w.$workspace.$project/workspace-frame.js', () => ({
  WorkspaceOpening: () => <p role='status'>Loading workspace</p>,
}));

describe('project entry module failure offline (WP4)', () => {
  it('should say the code is not on this device with a disabled Try again offline, then Reload once online', async () => {
    vi.stubGlobal('location', { ...globalThis.location, reload: pending.reload });
    vi.stubGlobal('navigator', { ...globalThis.navigator, onLine: false });
    try {
      render(<WorkspaceProjectRoute />);
      await act(async () => {
        pending.reject(new TypeError('Failed to fetch dynamically imported module'));
      });
      const notice = await screen.findByRole('alert', { name: 'Workspace unavailable' });
      expect(notice).toHaveTextContent(codeNotOnDeviceCopy.join(''));
      expect(notice).not.toHaveTextContent('Reload to continue');
      expect(screen.queryByRole('button', { name: 'Reload' })).not.toBeInTheDocument();
      // Offline a new realm would load nothing new, so Try again waits for the network.
      const tryAgain = screen.getByRole('button', { name: 'Try again' });
      expect(tryAgain).toBeDisabled();
      await userEvent.click(tryAgain);
      expect(pending.reload).not.toHaveBeenCalled();

      // The outcome is read at render: online again, the offline words would be false.
      vi.stubGlobal('navigator', { ...globalThis.navigator, onLine: true });
      act(() => {
        globalThis.dispatchEvent(new Event('online'));
      });
      expect(notice).toHaveTextContent('The workspace did not finish loading. Reload to continue.');
      expect(notice).not.toHaveTextContent(codeNotOnDeviceCopy[0]);
      await userEvent.click(screen.getByRole('button', { name: 'Reload' }));
      expect(pending.reload).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
