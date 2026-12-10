'use client';

import { useAuth, useResetPassword } from '@better-auth-ui/react';
import { Eye, EyeOff } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { SyntheticEvent } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';

import { Button } from '@taucad/ui/components/button';
import { CardContent, CardHeader, CardTitle } from '@taucad/ui/components/card';
import { AuthCard } from '#components/auth/auth-card.js';
import { Field, FieldDescription, FieldError, FieldGroup } from '@taucad/ui/components/field';
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@taucad/ui/components/input-group';
import { Spinner } from '@taucad/ui-kit/components/spinner';
import { cn } from '@taucad/ui/utils/cn';
import { Label } from '@taucad/ui/components/label';
import { passwordResetSignInState } from '#components/auth/sign-in.js';
import { isDesktopTarget } from '#lib/build-target.js';
import { textLinkVariants } from '@taucad/ui/components/text-link.variants';

export type ResetPasswordProps = {
  className?: string;
};

/**
 * Render a password reset form that validates the reset token from the URL, accepts a new password (and optional confirmation), and submits it to the auth client.
 *
 * The component checks for a `token` query parameter on mount and, if missing, shows an error toast and navigates to the sign-in page. It exposes per-field validation messages, toggles for password visibility, and disables inputs while the reset request is pending.
 *
 * @returns The password reset form UI ready to be mounted in the app layout.
 */
export function ResetPassword({ className }: ResetPasswordProps): React.JSX.Element {
  const { authClient, basePaths, emailAndPassword, localization, viewPaths, navigate, Link } = useAuth();

  const routerNavigate = useNavigate();

  const { mutate: resetPassword, isPending } = useResetPassword(authClient, {
    onSuccess: () => {
      const signInPath = `${basePaths.auth}/${viewPaths.auth.signIn}`;

      // The desktop shell owns its sign-in, so a toast is the only confirmation that survives the hand-off.
      if (isDesktopTarget()) {
        toast.success(localization.auth.passwordResetSuccess);
        navigate({ to: signInPath });
        return;
      }

      // In the browser the sign-in view shows a lasting notice instead of a toast that is gone before the form is read.
      // Replace the spent reset link so Back does not return to it.
      void routerNavigate(signInPath, { replace: true, state: passwordResetSignInState });
    },
  });

  const [isPasswordVisible, setIsPasswordVisible] = useState(false);
  const [isConfirmPasswordVisible, setIsConfirmPasswordVisible] = useState(false);

  const [fieldErrors, setFieldErrors] = useState<{
    password?: string;
    confirmPassword?: string;
  }>({});

  useEffect(() => {
    const searchParams = new URLSearchParams(globalThis.location.search);
    const token = searchParams.get('token')!;

    if (!token) {
      toast.error(localization.auth.invalidResetPasswordToken);
      navigate({ to: `${basePaths.auth}/${viewPaths.auth.signIn}` });
    }
  }, [basePaths.auth, localization.auth.invalidResetPasswordToken, viewPaths.auth.signIn, navigate]);

  function handleSubmit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();

    const searchParams = new URLSearchParams(globalThis.location.search);
    const token = searchParams.get('token')!;

    if (!token) {
      toast.error(localization.auth.invalidResetPasswordToken);
      navigate({ to: `${basePaths.auth}/${viewPaths.auth.signIn}` });
      return;
    }

    const formData = new FormData(event.currentTarget);
    const password = formData.get('password') as string;
    const confirmPassword = formData.get('confirmPassword') as string;

    if (emailAndPassword.confirmPassword && password !== confirmPassword) {
      toast.error(localization.auth.passwordsDoNotMatch);
      return;
    }

    resetPassword({ token, newPassword: password });
  }

  return (
    <AuthCard className={cn('w-full max-w-sm', className)}>
      <CardHeader>
        <CardTitle level={1} variant='title'>
          {localization.auth.resetPassword}
        </CardTitle>
      </CardHeader>

      <CardContent>
        <form onSubmit={handleSubmit}>
          <FieldGroup>
            <Field data-invalid={Boolean(fieldErrors.password)}>
              <Label htmlFor='password'>{localization.auth.password}</Label>

              <InputGroup>
                <InputGroupInput
                  id='password'
                  name='password'
                  type={isPasswordVisible ? 'text' : 'password'}
                  autoComplete='new-password'
                  placeholder={localization.auth.newPasswordPlaceholder}
                  required
                  minLength={emailAndPassword.minPasswordLength}
                  maxLength={emailAndPassword.maxPasswordLength}
                  disabled={isPending}
                  onChange={() => {
                    setFieldErrors((previous) => ({
                      ...previous,
                      password: undefined,
                    }));
                  }}
                  onInvalid={(event) => {
                    event.preventDefault();

                    setFieldErrors((previous) => ({
                      ...previous,
                      password: (event.target as HTMLInputElement).validationMessage,
                    }));
                  }}
                  aria-invalid={Boolean(fieldErrors.password)}
                />

                <InputGroupAddon align='inline-end'>
                  <InputGroupButton
                    surface='none'
                    aria-label={isPasswordVisible ? localization.auth.hidePassword : localization.auth.showPassword}
                    title={isPasswordVisible ? localization.auth.hidePassword : localization.auth.showPassword}
                    onClick={() => {
                      setIsPasswordVisible(!isPasswordVisible);
                    }}
                  >
                    {isPasswordVisible ? <EyeOff /> : <Eye />}
                  </InputGroupButton>
                </InputGroupAddon>
              </InputGroup>

              <FieldError>{fieldErrors.password}</FieldError>
            </Field>

            {emailAndPassword.confirmPassword && (
              <Field data-invalid={Boolean(fieldErrors.confirmPassword)}>
                <Label htmlFor='confirmPassword'>{localization.auth.confirmPassword}</Label>

                <InputGroup>
                  <InputGroupInput
                    id='confirmPassword'
                    name='confirmPassword'
                    type={isConfirmPasswordVisible ? 'text' : 'password'}
                    autoComplete='new-password'
                    placeholder={localization.auth.confirmPasswordPlaceholder}
                    required
                    minLength={emailAndPassword.minPasswordLength}
                    maxLength={emailAndPassword.maxPasswordLength}
                    disabled={isPending}
                    onChange={() => {
                      setFieldErrors((previous) => ({
                        ...previous,
                        confirmPassword: undefined,
                      }));
                    }}
                    onInvalid={(event) => {
                      event.preventDefault();

                      setFieldErrors((previous) => ({
                        ...previous,
                        confirmPassword: (event.target as HTMLInputElement).validationMessage,
                      }));
                    }}
                    aria-invalid={Boolean(fieldErrors.confirmPassword)}
                  />

                  <InputGroupAddon align='inline-end'>
                    <InputGroupButton
                      surface='none'
                      aria-label={
                        isConfirmPasswordVisible ? localization.auth.hidePassword : localization.auth.showPassword
                      }
                      title={isConfirmPasswordVisible ? localization.auth.hidePassword : localization.auth.showPassword}
                      onClick={() => {
                        setIsConfirmPasswordVisible(!isConfirmPasswordVisible);
                      }}
                    >
                      {isConfirmPasswordVisible ? <EyeOff /> : <Eye />}
                    </InputGroupButton>
                  </InputGroupAddon>
                </InputGroup>

                <FieldError>{fieldErrors.confirmPassword}</FieldError>
              </Field>
            )}

            <div className='flex flex-col gap-3'>
              <Button type='submit' disabled={isPending}>
                {isPending && <Spinner />}

                {localization.auth.resetPassword}
              </Button>
            </div>
          </FieldGroup>
        </form>

        <div className='mt-4 flex w-full flex-col items-center gap-3'>
          <FieldDescription className='text-center'>
            {localization.auth.rememberYourPassword}{' '}
            <Link
              href={`${basePaths.auth}/${viewPaths.auth.signIn}`}
              className={textLinkVariants({ underline: 'always' })}
            >
              {localization.auth.signIn}
            </Link>
          </FieldDescription>
        </div>
      </CardContent>
    </AuthCard>
  );
}
