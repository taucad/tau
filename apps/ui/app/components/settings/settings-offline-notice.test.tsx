// @vitest-environment jsdom

// oxlint-disable-next-line import/no-unassigned-import -- registers DOM matchers for this test module
import '@testing-library/jest-dom/vitest';
import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SettingsAuthGate } from '#components/settings/settings-auth-gate.js';
import { SettingsNeedConnection } from '#components/settings/settings-offline-notice.js';
import { settingsNeedConnectionCopy } from '#lib/offline-copy.js';

vi.mock('@better-auth-ui/react', () => ({
  useSession: () => ({ data: { user: { id: 'user-a' } }, isPending: false }),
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
});
