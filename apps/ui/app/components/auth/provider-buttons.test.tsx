// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProviderButtons } from '#components/auth/provider-buttons.js';

const authState = vi.hoisted((): { redirectTo: string; socialProviders: unknown[] } => ({
  redirectTo: '/',
  socialProviders: [],
}));
vi.mock('@better-auth-ui/react', () => ({ providerIcons: {}, useAuth: () => authState }));
vi.mock('#components/auth/provider-button.js', () => ({
  ProviderButton: ({ provider }: { provider: string }) => <button type='button'>{provider}</button>,
}));
afterEach(cleanup);

describe('configured provider IDs', () => {
  it('passes built-in and custom provider IDs to the sign-in owner', () => {
    authState.socialProviders = ['github', { id: 'company-sso', label: 'Company' }];
    render(<ProviderButtons />);
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['github', 'company-sso']);
    expect(screen.queryByRole('link', { name: 'Privacy Policy' })).not.toBeInTheDocument();
  });

  it('shows the terms and the privacy policy where Claude is offered', () => {
    authState.redirectTo = '/';
    authState.socialProviders = ['github', { id: 'claude', label: 'Claude' }];
    render(<ProviderButtons />);
    expect(screen.getByRole('button', { name: 'claude' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Terms' })).toHaveAttribute(
      'href',
      expect.stringMatching(/\/legal\/terms$/),
    );
    expect(screen.getByRole('link', { name: 'Privacy Policy' })).toBeInTheDocument();
  });

  it('does not offer Claude on the way to the CLI page, which a forwarded code can open', () => {
    authState.redirectTo = '/auth/cli?user_code=ABCD';
    authState.socialProviders = ['github', { id: 'claude', label: 'Claude' }];
    render(<ProviderButtons />);
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['github']);
  });
});
