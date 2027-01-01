import { authMutationKeys } from '@better-auth-ui/core';
import { useAuth, useFetchOptions, useSignInEmail } from '@better-auth-ui/react';
import { useIsMutating } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { CircleCheck } from 'lucide-react';
import { useLocation } from 'react-router';
import type { SyntheticEvent } from 'react';
import { toast } from 'sonner';

import { Button } from '@taucad/ui/components/button';
import { CardContent, CardHeader, CardTitle } from '@taucad/ui/components/card';
import { AuthCard } from '#components/auth/auth-card.js';
import { Checkbox } from '@taucad/ui/components/checkbox';
import { Field, FieldDescription, FieldError, FieldGroup, FieldSeparator } from '@taucad/ui/components/field';
import { Input } from '@taucad/ui/components/input';
import { Label } from '@taucad/ui/components/label';
import { Spinner } from '@taucad/ui-kit/components/spinner';
import { cn } from '@taucad/ui/utils/cn';
import { getCaptchaComponentFromPlugins } from '@taucad/ui-core/utils/auth-plugin';
import { ProviderButtons } from '#components/auth/provider-buttons.js';
import type { SocialLayout } from '#components/auth/provider-buttons.js';
import { useAuthEmailDraft } from '#components/auth/auth-email-draft.js';
import { authErrorMessage, betterFetchErrorBodyCode } from '@taucad/ui-core/utils/auth-error.utils';
import { CheckEmail } from '#components/auth/check-email.js';
import { textLinkVariants } from '@taucad/ui/components/text-link.variants';

/**
 * What a social sign-in that failed after the provider handed back says, keyed by the `error` Better Auth puts on
 * the `errorCallbackURL`. Anything unlisted gets the generic line.
 */
export const socialSignInErrorMessages: Readonly<Record<string, string>> = {
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Better Auth's error code
  account_not_linked:
    'This email already has a Tau account that is not verified yet. Sign in with your email and password and we will send you a new verification link.',
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Better Auth's error code
  unable_to_get_user_info: "That provider didn't share a verified email address. Sign in another way.",
};

export const socialSignInErrorMessage = (code: string): string =>
  socialSignInErrorMessages[code] ?? "We couldn't sign you in with that provider. Please try again.";

/** Router state the reset-password view hands to sign-in after a successful reset. Never put in the URL. */
export type SignInLocationState = {
  readonly passwordReset?: boolean;
};

export const passwordResetSignInState: SignInLocationState = { passwordReset: true };

export const passwordResetNotice = 'Password updated. Sign in with your new password.';

const isPasswordResetState = (state: unknown): boolean =>
  state instanceof Object && (state as SignInLocationState).passwordReset === true;

export type SignInProps = {
  className?: string;
  socialLayout?: SocialLayout;
  socialPosition?: 'top' | 'bottom';
};

/**
 * Render the sign-in form UI with email/password, magic link, and social provider options.
 *
 * @returns The rendered sign-in UI as a JSX element
 */
export function SignIn({ className, socialLayout, socialPosition = 'bottom' }: SignInProps): React.JSX.Element {
  const {
    authClient,
    basePaths,
    emailAndPassword,
    localization,
    plugins,
    redirectTo,
    socialProviders,
    viewPaths,
    navigate,
    Link,
  } = useAuth();

  const { fetchOptions, resetFetchOptions } = useFetchOptions();
  const { emailDraft, setEmailDraft } = useAuthEmailDraft();

  const [email, setEmail] = useState(emailDraft);
  const [password, setPassword] = useState('');
  // Set when a sign-in was refused for an unverified address. The API has already sent that address a fresh link
  // (`sendOnSignIn`), so the form gives way to the "Check your email" view instead of offering a second send.
  const [unverifiedEmail, setUnverifiedEmail] = useState<string | undefined>(undefined);

  // A social sign-in that failed comes back here with `?error=` (the provider buttons' `errorCallbackURL`).
  const location = useLocation();
  const socialError = new URLSearchParams(location.search).get('error');
  const isAfterPasswordReset = isPasswordResetState(location.state);
  useEffect(() => {
    if (socialError) {
      toast.error(socialSignInErrorMessage(socialError), {
        id: 'social-sign-in-error',
      });
    }
  }, [socialError]);

  const { mutate: signInEmail, isPending: signInEmailPending } = useSignInEmail(authClient, {
    onError: (error, { email }) => {
      setPassword('');

      if (betterFetchErrorBodyCode(error) === 'EMAIL_NOT_VERIFIED') {
        setUnverifiedEmail(email);
      } else {
        toast.error(authErrorMessage(error));
      }

      resetFetchOptions();
    },
    onSuccess: () => {
      navigate({ to: redirectTo });
    },
  });

  const signInMutating = useIsMutating({
    mutationKey: authMutationKeys.signIn.all,
  });
  const signUpMutating = useIsMutating({
    mutationKey: authMutationKeys.signUp.all,
  });
  const isPending = signInMutating + signUpMutating > 0;

  const Captcha = getCaptchaComponentFromPlugins(plugins);

  const [fieldErrors, setFieldErrors] = useState<{
    email?: string;
    password?: string;
  }>({});

  const handleSubmit = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();

    const formData = new FormData(event.currentTarget);
    const rememberMe = formData.get('rememberMe') === 'on';

    signInEmail({
      email,
      password,
      ...(emailAndPassword.rememberMe ? { rememberMe } : {}),
      fetchOptions,
    });
  };

  const showSeparator = emailAndPassword.enabled && socialProviders && socialProviders.length > 0;

  if (unverifiedEmail !== undefined) {
    return (
      <CheckEmail
        className={className}
        email={unverifiedEmail}
        reason='unverified-sign-in'
        onUseDifferentEmail={() => {
          setUnverifiedEmail(undefined);
        }}
      />
    );
  }

  return (
    <AuthCard className={cn('w-full max-w-sm', className)}>
      <CardHeader>
        <CardTitle level={1} variant='title'>
          {localization.auth.signIn}
        </CardTitle>
      </CardHeader>

      <CardContent>
        <div className='flex flex-col gap-6'>
          {isAfterPasswordReset && (
            <p role='status' className='flex items-start gap-2 rounded-md border px-3 py-2 text-sm'>
              <CircleCheck aria-hidden='true' className='mt-0.5 size-4 shrink-0 text-success' />
              {passwordResetNotice}
            </p>
          )}

          {socialPosition === 'top' && (
            <>
              {socialProviders && socialProviders.length > 0 && <ProviderButtons socialLayout={socialLayout} />}

              {showSeparator && (
                <FieldSeparator className='m-0 flex items-center text-xs *:data-[slot=field-separator-content]:bg-card'>
                  {localization.auth.or}
                </FieldSeparator>
              )}
            </>
          )}

          {emailAndPassword.enabled && (
            <form onSubmit={handleSubmit}>
              <FieldGroup>
                <Field data-invalid={Boolean(fieldErrors.email)}>
                  <Label htmlFor='email'>{localization.auth.email}</Label>

                  <Input
                    id='email'
                    name='email'
                    type='email'
                    autoComplete='email'
                    value={email}
                    placeholder={localization.auth.emailPlaceholder}
                    required
                    disabled={isPending}
                    onChange={(event) => {
                      setEmail(event.currentTarget.value);
                      setEmailDraft(event.currentTarget.value);
                      setFieldErrors((previous) => ({
                        ...previous,
                        email: undefined,
                      }));
                    }}
                    onInvalid={(event) => {
                      event.preventDefault();

                      setFieldErrors((previous) => ({
                        ...previous,
                        email: (event.target as HTMLInputElement).validationMessage,
                      }));
                    }}
                    aria-invalid={Boolean(fieldErrors.email)}
                  />

                  <FieldError>{fieldErrors.email}</FieldError>
                </Field>

                <Field data-invalid={Boolean(fieldErrors.password)}>
                  <Label htmlFor='password'>{localization.auth.password}</Label>

                  <Input
                    id='password'
                    name='password'
                    type='password'
                    autoComplete='current-password'
                    value={password}
                    onChange={(event) => {
                      setPassword(event.target.value);

                      setFieldErrors((previous) => ({
                        ...previous,
                        password: undefined,
                      }));
                    }}
                    placeholder={localization.auth.passwordPlaceholder}
                    required
                    minLength={emailAndPassword.minPasswordLength}
                    maxLength={emailAndPassword.maxPasswordLength}
                    disabled={isPending}
                    onInvalid={(event) => {
                      event.preventDefault();

                      setFieldErrors((previous) => ({
                        ...previous,
                        password: (event.target as HTMLInputElement).validationMessage,
                      }));
                    }}
                    aria-invalid={Boolean(fieldErrors.password)}
                  />

                  <FieldError>{fieldErrors.password}</FieldError>
                </Field>

                {emailAndPassword.rememberMe && (
                  <Field className='my-1'>
                    {/* Under a coarse pointer the checkbox is reached through a 44px row: its label fills the rest of it. */}
                    <div className='flex items-center gap-3 pointer-coarse:min-h-touch-row'>
                      <Checkbox id='rememberMe' name='rememberMe' disabled={isPending} />

                      <Label
                        htmlFor='rememberMe'
                        className='cursor-action rounded-sm px-1 py-0.5 text-sm font-normal transition-colors hover:bg-accent pointer-coarse:flex-1 pointer-coarse:self-stretch'
                      >
                        {localization.auth.rememberMe}
                      </Label>
                    </div>
                  </Field>
                )}

                {Captcha && <div className='flex justify-center'>{Captcha}</div>}

                <div className='flex flex-col gap-3'>
                  <Button type='submit' disabled={isPending}>
                    {signInEmailPending && <Spinner />}

                    {localization.auth.signIn}
                  </Button>

                  {plugins.flatMap((plugin) =>
                    (plugin.authButtons ?? []).map((AuthButton, index) => (
                      <AuthButton key={`${plugin.id}-${index.toString()}`} view='signIn' />
                    )),
                  )}
                </div>
              </FieldGroup>
            </form>
          )}

          {socialPosition === 'bottom' && (
            <>
              {showSeparator && (
                <FieldSeparator className='flex items-center text-xs *:data-[slot=field-separator-content]:bg-card'>
                  {localization.auth.or}
                </FieldSeparator>
              )}

              {socialProviders && socialProviders.length > 0 && <ProviderButtons socialLayout={socialLayout} />}
            </>
          )}
        </div>

        <div className='mt-4 flex w-full flex-col items-center gap-3'>
          {emailAndPassword.forgotPassword && (
            <Link
              href={`${basePaths.auth}/${viewPaths.auth.forgotPassword}`}
              className={cn('self-center text-sm', textLinkVariants())}
            >
              {localization.auth.forgotPasswordLink}
            </Link>
          )}

          {emailAndPassword.enabled && (
            <FieldDescription className='text-center'>
              {localization.auth.needToCreateAnAccount}{' '}
              <Link
                href={`${basePaths.auth}/${viewPaths.auth.signUp}`}
                className={textLinkVariants({ underline: 'always' })}
              >
                {localization.auth.signUp}
              </Link>
            </FieldDescription>
          )}
        </div>
      </CardContent>
    </AuthCard>
  );
}
