// @vitest-environment jsdom
/**
 * Route qualification drives this notice on installed candidates over CDP with the steps in
 * `desktop-update.qualification.ts`. These tests run those same steps against the shipping notice, so a rename fails
 * here, in CI, rather than after ten minutes on a signed candidate (run 47058571987).
 */
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SidebarProvider } from '@taucad/ui/components/sidebar';
import type { DesktopUpdateBridge, DesktopUpdateSnapshot } from '@taucad/types/desktop-updates';
import { DesktopUpdateControl } from '#components/nav/desktop-update.js';
import {
  driveFailedUpdateCard,
  qualificationUpdateCard,
  waitForUpdateReady,
} from '#components/nav/desktop-update.qualification.js';
import type { UpdateCardLocator, UpdateCardScope } from '#components/nav/desktop-update.qualification.js';

vi.mock('@taucad/files-ui/filesystem/desktop-bridge', () => ({ desktopUpdates: () => undefined }));
afterEach(cleanup);

/** The harness's Playwright calls over Testing Library: role and exact accessible name, visible elements only. */
const scopeOf = (root: () => HTMLElement): UpdateCardScope => ({
  getByRole: (role, { name }) => {
    const find = (): HTMLElement => within(root()).getByRole(role, { name });
    const locator: UpdateCardLocator = {
      ...scopeOf(find),
      waitFor: async ({ timeout }) => {
        await waitFor(find, { timeout: Math.min(timeout ?? 1000, 1000) });
      },
      click: async () => {
        fireEvent.click(find());
      },
      getAttribute: async (attribute) => find().getAttribute(attribute),
    };
    return locator;
  },
});
const page = scopeOf(() => document.body);

const current: DesktopUpdateSnapshot = {
  revision: 1,
  requestId: 0,
  phase: 'current',
  currentVersion: '0.6.0-staging.2088',
  channel: 'staging',
  downloadPage: 'https://taucad.dev/download',
};
/* What main publishes when the mirror refuses the descriptor: `failed` drops the offer and reports `error`. */
const refused: DesktopUpdateSnapshot = {
  ...current,
  revision: 2,
  phase: 'error',
  detail: 'Update failed: Update descriptor request or redirect was refused. Check again to retry.',
};
const downloaded: DesktopUpdateSnapshot = {
  ...current,
  revision: 4,
  phase: 'ready',
  version: '0.6.0-staging.2090',
  releasePage: 'https://github.com/taucad/tau/releases/tag/desktop-staging%400.6.0-staging.2090',
};

const mount = (initial: DesktopUpdateSnapshot) => {
  let listener: ((snapshot: DesktopUpdateSnapshot) => void) | undefined;
  const emit = (snapshot: DesktopUpdateSnapshot): void => {
    act(() => {
      listener?.(snapshot);
    });
  };
  const bridge: DesktopUpdateBridge = {
    snapshot: async () => initial,
    subscribe: (handler) => {
      listener = handler;
      return () => undefined;
    },
    /* Main checks again, finds the update and downloads it; the notice hears each phase. */
    check: vi.fn(async () => {
      setTimeout(() => {
        emit({ ...downloaded, revision: 3, phase: 'downloading' });
        emit(downloaded);
      }, 0);
    }),
    install: vi.fn(async () => undefined),
    download: vi.fn(async () => undefined),
  };
  render(
    <SidebarProvider>
      <DesktopUpdateControl bridge={bridge} />
    </SidebarProvider>,
  );
  return { bridge, emit };
};

describe('route qualification steps on the shipping update notice', () => {
  it('sees a refused descriptor as the failed notice (a/offline)', async () => {
    const { emit } = mount(current);
    emit(refused);
    await driveFailedUpdateCard(page, 'offline', 1000);
  });

  it('asks again from the failed notice and waits for the downloaded update (a/check)', async () => {
    const { bridge } = mount(refused);
    await driveFailedUpdateCard(page, 'check', 1000);
    expect(bridge.check).toHaveBeenCalledOnce();
    /* The retry is a check: the ordinary quit that follows (quit-ready) installs, never a restart from here. */
    expect(bridge.install).not.toHaveBeenCalled();
    expect(bridge.download).not.toHaveBeenCalled();
  });

  it('asks again without closing details main already opened (a/retry)', async () => {
    const { bridge, emit } = mount(current);
    emit({ ...refused, requestId: 1 });
    expect(
      await page
        .getByRole('button', { name: qualificationUpdateCard.failedTitle, exact: true })
        .getAttribute('aria-expanded'),
    ).toBe('true');
    await driveFailedUpdateCard(page, 'retry', 1000);
    expect(bridge.check).toHaveBeenCalledOnce();
  });

  it('waits for the ready notice before an ordinary quit (quit-ready)', async () => {
    mount(downloaded);
    await waitForUpdateReady(page, 1000);
  });

  it('fails when the notice does not say the update failed', async () => {
    mount(downloaded);
    await expect(driveFailedUpdateCard(page, 'offline', 200)).rejects.toThrow();
  });
});
