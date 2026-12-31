'use client';

import { readDesktopAuthorization } from '#lib/desktop-oauth.js';
import type React from 'react';
import { authMutationKeys } from '@better-auth-ui/core';
import { useAuth, useSignInSocial } from '@better-auth-ui/react';
import { useIsMutating } from '@tanstack/react-query';
import type { ComponentProps } from 'react';

import { Button } from '@taucad/ui/components/button';
import {
  chatgptProviderId,
  claudeProviderId,
  socialProviderDisplay,
} from '@taucad/settings-ui/components/auth/social-providers';
import { Spinner } from '@taucad/ui-kit/components/spinner';

export type ProviderButtonProps = {
  /** The Better Auth provider id. */
  provider: string;
  activeProvider?: string;
  onActiveProviderChange: (provider?: string) => void;
  display?: 'full' | 'name' | 'icon';
} & Omit<ComponentProps<typeof Button>, 'onClick' | 'children' | 'disabled' | 'className'>;

/**
 * Social provider sign-in button.
 *
 * @param props - Social provider button rendering and loading-state options.
 */
/**
 * For a native app's sign-in page (DSI-3): a refused sign-in returns to the same request rather than a bare sign-in
 * page, and after "Use a different account" (`prompt=login`) GitHub and Google show their own account chooser, or they
 * would silently return the account already signed in there. The others take no such prompt.
 *
 * @param provider - The provider the button signs in with.
 * @param baseURL - The web app's origin.
 * @returns The extra social sign-in options, or none outside a desktop request.
 */
const desktopSignInOptions = (
  provider: string,
  baseURL: string,
): { errorCallbackURL?: string; additionalParams?: Record<string, string> } => {
  const authorization = readDesktopAuthorization(globalThis.location.search);
  if (authorization === undefined) {
    return {};
  }
  return {
    errorCallbackURL: `${baseURL}${globalThis.location.pathname}${globalThis.location.search}`,
    ...(authorization.prompts.includes('login') && (provider === 'github' || provider === 'google')
      ? { additionalParams: { prompt: 'select_account' } }
      : {}),
  };
};

/**
 * Anthropic fixes the colours, border and type of its button, in light and in dark; only its size may change.
 * https://platform.claude.com/docs/en/manage-claude/oauth-apps/buttons
 */
const claudeLook = {
  className:
    'border border-[#87867F] bg-[#FFFFFF] font-[family-name:ui-sans-serif,system-ui,sans-serif] font-medium text-[#141413] shadow-none hover:bg-[#F5F4ED] hover:text-[#141413] dark:border-[#73726C] dark:bg-[#141413] dark:text-[#FAF9F5] dark:hover:bg-[#262624] dark:hover:text-[#FAF9F5]',
  // A surface would redraw the button in Tau's colours at phone width; the height still follows its neighbours.
  surface: 'none',
  controlSize: 'control',
} as const;

export function ProviderButton({
  provider,
  activeProvider,
  onActiveProviderChange,
  display = 'full',
  variant = 'outline',
  ...props
}: ProviderButtonProps): React.JSX.Element {
  const { authClient, baseURL, basePaths, localization, redirectTo, viewPaths } = useAuth();

  const callbackURL = `${baseURL}${redirectTo}`;
  // Without it a refused sign-in (an unverified password account with the same email) ended on the API's JSON 404.
  const errorCallbackURL = `${baseURL}${basePaths.auth}/${viewPaths.auth.signIn}`;

  const { mutate: signInSocial } = useSignInSocial(authClient, {
    onError: () => {
      globalThis.setTimeout(() => {
        onActiveProviderChange();
      }, 250);
    },
  });

  const { name: providerName, Icon: ProviderIcon } = socialProviderDisplay(provider);

  const signInMutating = useIsMutating({
    mutationKey: authMutationKeys.signIn.all,
  });
  const signUpMutating = useIsMutating({
    mutationKey: authMutationKeys.signUp.all,
  });
  const isPending = signInMutating + signUpMutating > 0;
  const isActiveProvider = activeProvider === provider;
  const isDisabled = isPending || activeProvider !== undefined;

  return (
    <Button
      type='button'
      variant={variant}
      disabled={isDisabled}
      onClick={() => {
        onActiveProviderChange(provider);
        signInSocial({ provider, callbackURL, errorCallbackURL, ...desktopSignInOptions(provider, baseURL) });
      }}
      {...props}
      {...(provider === claudeProviderId ? claudeLook : {})}
      // OpenAI asks for this mark on each of its buttons, to verify the integration.
      data-oai-siwc-button={provider === chatgptProviderId ? '' : undefined}
      // Only the icon-only layout has no visible text; otherwise the visible text is the name (WCAG 2.5.3).
      aria-label={display === 'icon' ? providerName : undefined}
      aria-busy={isActiveProvider}
    >
      {/* The icon is `role=img` named by its provider: hidden, or the name repeats it. */}
      {isActiveProvider ? <Spinner /> : ProviderIcon ? <ProviderIcon aria-hidden /> : null}

      {display === 'full'
        ? localization.auth.continueWith.replace('{{provider}}', providerName)
        : display === 'name'
          ? providerName
          : null}
    </Button>
  );
}
