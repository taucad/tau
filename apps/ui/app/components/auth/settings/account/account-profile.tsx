import { useAuth, useListAccounts, useSession, useUpdateUser } from '@better-auth-ui/react';
import { Check, ChevronRight, ShieldCheck, Trash2, Upload } from 'lucide-react';
import { useId, useState } from 'react';
import type { SyntheticEvent } from 'react';
import { toast } from 'sonner';
import { SettingsGroup } from '@taucad/settings-ui/components/settings/settings-item';
import { Button } from '@taucad/ui/components/button';
import { ButtonBase } from '@taucad/ui/components/button-base';
import { Input } from '@taucad/ui/components/input';
import { Label } from '@taucad/ui/components/label';
import { DrawerAction } from '@taucad/ui/components/drawer';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@taucad/ui/components/dropdown-menu';
import { Skeleton } from '@taucad/ui/components/skeleton';
import { Spinner } from '@taucad/ui-kit/components/spinner';
import { cn } from '@taucad/ui/utils/cn';
import { useAvatarActions } from '#components/auth/settings/account/change-avatar.js';
import { UserAvatar } from '#components/auth/user/user-avatar.js';
import { SettingsHeaderEnd } from '#components/settings/settings-header.js';
import { CloudAccountClosure } from '#cloud/settings-billing.js';
import { useSettingsDialog } from '#hooks/use-settings-dialog.js';

/** The sign-in providers' names, as Security lists them. */
const providerNames: Readonly<Record<string, string>> = {
  github: 'GitHub',
  google: 'Google',
  apple: 'Apple',
  credential: 'Password',
};

/** A label-and-value line inside the profile card (OP97): the label muted at the leading edge, the value after it. */
const fieldRowClassName = 'flex min-h-13 items-center gap-4';
const fieldLabelClassName = 'w-24 shrink-0 text-base text-muted-foreground';

/**
 * Settings › Account on a phone, as Claude's Profile (OP97): the header's Save check (disabled until the name changes),
 * a large avatar with Edit photo, one card of Name (edited in place) and Email (read-only: sign-in is a provider or an
 * email link), Sign-in methods leading to Security, and a Delete account row that opens Tau's closure confirmation
 * where this deployment offers closure.
 *
 * @returns The Account page body.
 */
export function AccountProfile(): React.JSX.Element {
  const { authClient, localization } = useAuth();
  const { data: session } = useSession(authClient);
  const { data: accounts } = useListAccounts(authClient);
  const { open: openSettings } = useSettingsDialog();
  const avatar = useAvatarActions();
  const formId = useId();
  const nameId = useId();
  const savedName = session?.user.name ?? '';
  // The draft follows the saved name until the person edits it.
  const [draft, setDraft] = useState<string>();
  const name = draft ?? savedName;
  const isDirty = session !== undefined && session !== null && name.trim() !== '' && name.trim() !== savedName;

  const { mutate: updateUser, isPending } = useUpdateUser(authClient, {
    onSuccess: () => {
      setDraft(undefined);
      toast.success(localization.settings.profileUpdatedSuccess);
    },
  });

  const handleSubmit = (event: SyntheticEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (isDirty) {
      updateUser({ name: name.trim() });
    }
  };

  const providers = [...new Set((accounts ?? []).map((account) => providerNames[account.providerId] ?? 'Email link'))];

  return (
    <div data-slot='account-page' className='flex w-full flex-col gap-6'>
      <SettingsHeaderEnd isReplacingClose>
        {/* A chrome check circle in Close's place: greyed until a field differs from the saved account. */}
        <DrawerAction
          type='submit'
          form={formId}
          aria-label='Save'
          data-slot='account-save'
          variant={isDirty ? 'default' : 'outline'}
          disabled={!isDirty || isPending}
        >
          {isPending ? <Spinner /> : <Check aria-hidden className='size-5' strokeWidth={1.75} />}
        </DrawerAction>
      </SettingsHeaderEnd>

      <div className='flex flex-col items-center gap-3 pt-2'>
        {avatar.fileInput}
        <UserAvatar className='size-24 text-4xl font-semibold' isPending={avatar.isPending} />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant='outline' shape='round' disabled={!avatar.isReady || avatar.isPending}>
              {avatar.isPending ? <Spinner /> : undefined}
              Edit photo
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align='center' drawerTitle='Edit photo'>
            <DropdownMenuItem onClick={avatar.upload}>
              <Upload className='text-muted-foreground' />
              {localization.settings.uploadAvatar}
            </DropdownMenuItem>
            {avatar.hasImage ? (
              <DropdownMenuItem variant='destructive' onClick={avatar.remove}>
                <Trash2 />
                {localization.settings.deleteAvatar}
              </DropdownMenuItem>
            ) : undefined}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <div className='flex flex-col gap-2'>
        <form id={formId} aria-label='Profile' onSubmit={handleSubmit}>
          <SettingsGroup>
            <Label htmlFor={nameId} data-slot='account-field-row' className={cn(fieldRowClassName, 'font-normal')}>
              <span className={fieldLabelClassName}>{localization.auth.name}</span>
              {session ? (
                <Input
                  variant='inline'
                  id={nameId}
                  name='name'
                  autoComplete='name'
                  required
                  value={name}
                  disabled={isPending}
                  placeholder={localization.auth.name}
                  data-account-field=''
                  className='h-11 flex-1 text-base text-foreground'
                  onChange={(event) => {
                    setDraft(event.currentTarget.value);
                  }}
                />
              ) : (
                <Skeleton className='h-5 flex-1' />
              )}
            </Label>
            <div data-slot='account-field-row' className={fieldRowClassName}>
              <span className={fieldLabelClassName}>Email</span>
              <span data-slot='account-value' className='min-w-0 flex-1 truncate text-base text-muted-foreground'>
                {session?.user.email}
              </span>
            </div>
          </SettingsGroup>
        </form>
        <p className='px-4 text-xs text-muted-foreground'>
          Members of a shared project see your name in its history, unless you hide it in Data controls. You sign in
          with a linked account or an email link, so your email can’t be changed here.
        </p>
      </div>

      <div className='flex flex-col gap-2'>
        <SettingsGroup title='Sign-in methods'>
          <ButtonBase
            type='button'
            data-slot='account-security'
            className='-mx-4 flex min-h-13 items-center gap-3 px-4 text-left text-base hover:bg-accent/50 focus-visible:focus-outline'
            onClick={() => {
              openSettings('security');
            }}
          >
            <ShieldCheck aria-hidden className='size-4 shrink-0 text-muted-foreground' />
            <span className='min-w-0 flex-1'>Security</span>
            <span className='truncate text-muted-foreground'>{providers.join(', ')}</span>
            <ChevronRight aria-hidden className='size-4 shrink-0 text-muted-foreground' />
          </ButtonBase>
        </SettingsGroup>
        <p className='px-4 text-xs text-muted-foreground'>
          Link or unlink a provider, set a password and see your sessions in Security.
        </p>
      </div>

      <AccountDelete />
    </div>
  );
}

/** The Delete account card, present only where this deployment offers closure (Tau Cloud, signed in). */
function AccountDelete(): React.JSX.Element {
  return (
    <div data-slot='account-delete-card' className='empty:hidden'>
      <CloudAccountClosure presentation='account' />
    </div>
  );
}
