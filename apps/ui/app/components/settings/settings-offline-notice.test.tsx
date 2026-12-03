// @vitest-environment jsdom

// oxlint-disable-next-line import/no-unassigned-import -- registers DOM matchers for this test module
import '@testing-library/jest-dom/vitest';
import { act, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SettingsAuthGate } from '#components/settings/settings-auth-gate.js';
import { SettingsNeedConnection, useSectionsOpenedOnline } from '#components/settings/settings-offline-notice.js';
import { settingsNeedConnectionCopy } from '#lib/offline-copy.js';

type TestSession = { readonly data: { readonly user: { readonly id: string } } | undefined; readonly isPending: false };
const auth = vi.hoisted((): { session: TestSession } => ({
  session: { data: { user: { id: 'user-a' } }, isPending: false },
}));
vi.mock('@better-auth-ui/react', () => ({
  useSession: () => auth.session,
}));
vi.mock('#lib/auth-client.js', () => ({ authClient: {} }));
vi.mock('#hooks/use-auth-links.js', () => ({ useAuthLinks: () => ({ signIn: '/auth/sign-in' }) }));

const setOnline = (onLine: boolean): void => {
  vi.stubGlobal('navigator', { ...globalThis.navigator, onLine });
};

describe('settings that need the server, offline', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('should announce the offline notice in place of the settings while the page reads offline', () => {
    setOnline(false);
    render(
      <SettingsNeedConnection>
        <p>Model list</p>
      </SettingsNeedConnection>,
    );

    expect(screen.queryByText('Model list')).not.toBeInTheDocument();
    // A live status, so going offline with the dialog open is announced.
    expect(screen.getByRole('status')).toHaveTextContent(settingsNeedConnectionCopy.join(''));
  });

  it('should announce going offline through a status region that exists before the notice text', () => {
    setOnline(true);
    render(
      <SettingsNeedConnection>
        <p>Model list</p>
      </SettingsNeedConnection>,
    );
    const region = screen.getByRole('status');
    expect(region).toBeEmptyDOMElement();

    setOnline(false);
    act(() => {
      globalThis.dispatchEvent(new Event('offline'));
    });

    // The same live region receives the text, so assistive technology reads it.
    expect(screen.getByRole('status')).toBe(region);
    expect(region).toHaveTextContent(settingsNeedConnectionCopy.join(''));
    expect(screen.queryByText('Model list')).not.toBeInTheDocument();
  });

  it('should bring the settings back when the browser reports the network again', () => {
    setOnline(false);
    render(
      <SettingsNeedConnection>
        <p>Model list</p>
      </SettingsNeedConnection>,
    );
    setOnline(true);
    act(() => {
      globalThis.dispatchEvent(new Event('online'));
    });

    expect(screen.getByText('Model list')).toBeInTheDocument();
    expect(screen.queryByText(settingsNeedConnectionCopy[0])).not.toBeInTheDocument();
  });

  it('should show the offline notice, not the sign-in prompt or the account, behind the auth gate offline', () => {
    setOnline(false);
    render(
      <SettingsAuthGate>
        <p>Account details</p>
      </SettingsAuthGate>,
    );

    expect(screen.queryByText('Account details')).not.toBeInTheDocument();
    expect(screen.queryByText('Sign in required')).not.toBeInTheDocument();
    expect(screen.getByText(settingsNeedConnectionCopy[1])).toBeInTheDocument();
  });

  it('should show a signed-in account behind the auth gate online', () => {
    setOnline(true);
    render(
      <SettingsAuthGate>
        <p>Account details</p>
      </SettingsAuthGate>,
    );

    expect(screen.getByText('Account details')).toBeInTheDocument();
  });

  describe('a section that stays mounted offline once open (Billing)', () => {
    const mounts = { count: 0 };
    /** Stands in for Billing: counts its mounts, so a remount (which drops a payment in flight) shows. */
    function Billing(): React.JSX.Element {
      useEffect(() => {
        mounts.count += 1;
      }, []);
      return <p>Billing details</p>;
    }
    const goOnline = (onLine: boolean): void => {
      setOnline(onLine);
      act(() => {
        globalThis.dispatchEvent(new Event(onLine ? 'online' : 'offline'));
      });
    };

    afterEach(() => {
      mounts.count = 0;
      auth.session = { data: { user: { id: 'user-a' } }, isPending: false };
    });
    /** The Settings dialog's content: it remembers, for this dialog session, which sections were open online. */
    function Dialog({ section }: { readonly section: 'billing' | 'general' }): React.JSX.Element {
      const openedOnline = useSectionsOpenedOnline(section);
      return section === 'billing' ? (
        <SettingsAuthGate hasOpenedOnline={openedOnline.has('billing')}>
          <Billing />
        </SettingsAuthGate>
      ) : (
        <p>General</p>
      );
    }

    it('should keep a section opened online mounted when the page goes offline, without the notice', () => {
      setOnline(true);
      render(<Dialog section='billing' />);
      expect(mounts.count).toBe(1);

      goOnline(false);
      // Unmounting would drop a payment result in flight and its request id; the section disables what needs the
      // server itself.
      expect(screen.getByText('Billing details')).toBeInTheDocument();
      expect(mounts.count).toBe(1);
      expect(screen.queryByText(settingsNeedConnectionCopy[1])).not.toBeInTheDocument();

      goOnline(true);
      expect(mounts.count).toBe(1);
    });

    it('should open Billing offline after it was open online earlier in the same dialog session', () => {
      setOnline(true);
      const view = render(<Dialog section='billing' />);
      view.rerender(<Dialog section='general' />);
      goOnline(false);
      view.rerender(<Dialog section='billing' />);

      // The flag belongs to the dialog session, not to one mount of the section.
      expect(screen.getByText('Billing details')).toBeInTheDocument();
      expect(screen.queryByText(settingsNeedConnectionCopy[1])).not.toBeInTheDocument();
    });

    it('should show the offline notice for a section first opened offline, with no session to render it for', () => {
      auth.session = { data: undefined, isPending: false };
      setOnline(false);
      render(<Dialog section='billing' />);
      expect(screen.queryByText('Billing details')).not.toBeInTheDocument();
      expect(screen.queryByText('Sign in required')).not.toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent(settingsNeedConnectionCopy.join(''));

      auth.session = { data: { user: { id: 'user-a' } }, isPending: false };
      goOnline(true);
      expect(screen.getByText('Billing details')).toBeInTheDocument();
      expect(screen.getByRole('status')).toBeEmptyDOMElement();
    });
  });
});
