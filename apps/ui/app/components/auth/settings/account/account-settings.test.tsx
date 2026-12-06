import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { AccountSettings } from '#components/auth/settings/account/account-settings.js';
import { SettingsHeaderEndProvider, SettingsSheetHeader } from '#components/settings/settings-header.js';

const fixture = vi.hoisted(() => ({
  session: {
    user: { name: 'Ada Lovelace', email: 'ada@example.com', image: undefined as string | undefined },
  },
  updateUser: vi.fn(),
  onUpdated: undefined as (() => void) | undefined,
  openSettings: vi.fn(),
  hasClosure: true,
}));

vi.mock('@better-auth-ui/react', () => ({
  useAuth: () => ({
    authClient: {},
    plugins: [],
    avatar: { size: 128, extension: 'png', resize: vi.fn(), upload: vi.fn(), delete: vi.fn() },
    localization: {
      auth: { name: 'Name' },
      settings: {
        uploadAvatar: 'Upload avatar',
        deleteAvatar: 'Delete avatar',
        changeAvatar: 'Change avatar',
        avatar: 'Avatar',
        profileUpdatedSuccess: 'Profile updated',
        avatarChangedSuccess: 'Avatar changed',
        avatarDeletedSuccess: 'Avatar deleted',
      },
    },
  }),
  useSession: () => ({ data: fixture.session, isPending: false }),
  useListAccounts: () => ({ data: [{ id: 'account', providerId: 'github' }], isPending: false }),
  useUpdateUser: (_client: unknown, options?: { onSuccess?: () => void }) => {
    fixture.onUpdated = options?.onSuccess;
    return { mutate: fixture.updateUser, isPending: false };
  },
}));
vi.mock('#components/auth/settings/account/email-deliverability-banner.js', () => ({
  EmailDeliverabilityBanner: () => undefined,
}));
vi.mock('#components/auth/user/user-avatar.js', () => ({
  UserAvatar: () => <span data-testid='avatar' />,
}));
vi.mock('#hooks/use-settings-dialog.js', () => ({
  useSettingsDialog: () => ({ open: fixture.openSettings }),
}));
/* Closure itself is billing-ui's (its own tests); here only whether the deployment offers it. */
vi.mock('#cloud/settings-billing.js', () => ({
  CloudAccountClosure: ({ presentation }: { presentation?: string }) =>
    fixture.hasClosure ? (
      <button type='button'>{presentation === 'account' ? 'Delete account' : 'Close account'}</button>
    ) : undefined,
}));
vi.mock('#lib/build-target.js', () => ({ isDesktopTarget: () => false }));

/** Settings › Account under the phone Settings header, as `SettingsSurface` draws it. */
function PhoneAccount(): React.JSX.Element {
  const [slot, setSlot] = useState<HTMLElement>();
  return (
    <TooltipProvider>
      <SettingsSheetHeader
        close={() => undefined}
        endSlotRef={(element) => {
          setSlot(element ?? undefined);
        }}
      >
        Account
      </SettingsSheetHeader>
      <SettingsHeaderEndProvider value={slot}>
        <AccountSettings />
      </SettingsHeaderEndProvider>
    </TooltipProvider>
  );
}

/** Report a viewport below the 768px breakpoint, as a phone does. */
const stubPhone = (): void => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('max-width'),
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    onchange: null,
    dispatchEvent: vi.fn(),
  }));
  vi.stubGlobal('innerWidth', 390);
};

describe('Settings › Account on a phone (OP97)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fixture.session.user = { name: 'Ada Lovelace', email: 'ada@example.com', image: undefined };
    fixture.hasClosure = true;
    stubPhone();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('puts Save in Close’s place, disabled until the name changes and again after it saves', async () => {
    render(<PhoneAccount />);
    const header = screen.getByRole('banner');
    const save = within(header).getByRole('button', { name: 'Save' });
    expect(save).toBeDisabled();
    expect(header.querySelector('[data-replaces-close]')).not.toBeNull();

    const name = screen.getByRole('textbox', { name: 'Name' });
    await userEvent.clear(name);
    await userEvent.type(name, 'Ada King');
    expect(save).toBeEnabled();

    await userEvent.click(save);
    expect(fixture.updateUser).toHaveBeenCalledWith({ name: 'Ada King' });
    fixture.session.user = { ...fixture.session.user, name: 'Ada King' };
    fixture.onUpdated?.();
    expect(await within(header).findByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('keeps Save disabled for a blank name or the saved name', async () => {
    render(<PhoneAccount />);
    const save = within(screen.getByRole('banner')).getByRole('button', { name: 'Save' });
    const name = screen.getByRole('textbox', { name: 'Name' });
    await userEvent.clear(name);
    expect(save).toBeDisabled();
    await userEvent.type(name, 'Ada Lovelace');
    expect(save).toBeDisabled();
  });

  it('shows Email read-only', () => {
    render(<PhoneAccount />);
    expect(screen.getByText('ada@example.com')).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: /email/i })).not.toBeInTheDocument();
  });

  it('lists Upload avatar under Edit photo, and Delete avatar only with a photo', async () => {
    const { unmount } = render(<PhoneAccount />);
    await userEvent.click(screen.getByRole('button', { name: 'Edit photo' }));
    expect(await screen.findByText('Upload avatar')).toBeInTheDocument();
    expect(screen.queryByText('Delete avatar')).not.toBeInTheDocument();
    unmount();

    fixture.session.user = { ...fixture.session.user, image: 'https://example.com/ada.png' };
    render(<PhoneAccount />);
    await userEvent.click(screen.getByRole('button', { name: 'Edit photo' }));
    expect(await screen.findByText('Delete avatar')).toBeInTheDocument();
  });

  it('leads Sign-in methods to Security', async () => {
    render(<PhoneAccount />);
    await userEvent.click(screen.getByRole('button', { name: /Security/ }));
    expect(fixture.openSettings).toHaveBeenCalledWith('security');
  });

  it('shows Delete account where the deployment offers closure, and no card where it hides it', () => {
    const { container, unmount } = render(<PhoneAccount />);
    expect(screen.getByRole('button', { name: 'Delete account' })).toBeInTheDocument();
    unmount();

    fixture.hasClosure = false;
    render(<PhoneAccount />);
    expect(screen.queryByRole('button', { name: 'Delete account' })).not.toBeInTheDocument();
    expect(container.querySelector('[data-slot=account-delete-card]:not(:empty)')).toBeNull();
  });
});

describe('Settings › Account from md up', () => {
  it('keeps the shipped Profile rows with no Account page header controls', () => {
    render(
      <TooltipProvider>
        <AccountSettings />
      </TooltipProvider>,
    );
    expect(screen.getByRole('textbox', { name: 'Name' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit photo' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete account' })).not.toBeInTheDocument();
  });
});
