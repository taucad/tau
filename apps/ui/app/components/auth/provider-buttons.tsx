import { getProviderId } from '@better-auth-ui/core';
import { useAuth } from '@better-auth-ui/react';
import { useState } from 'react';
import type React from 'react';

import { cn } from '@taucad/ui/utils/cn';
import { claudeProviderId } from '@taucad/settings-ui/components/auth/social-providers';
import { legalUrl } from '#lib/legal-url.js';
import { textLinkVariants } from '@taucad/ui/components/text-link.variants';
import { ProviderButton } from '#components/auth/provider-button.js';

export type ProviderButtonsProps = {
  socialLayout?: SocialLayout;
};

export type SocialLayout = 'auto' | 'horizontal' | 'vertical' | 'grid';

/**
 * Render sign-in buttons for configured social providers. Each button owns its own sign-in mutation
 * and reads the shared sign-in pending state from React Query.
 *
 * @param socialLayout - Preferred layout for the provider buttons; `"auto"` stacks them, so each keeps its
 *   words (Claude's button may not be an icon alone).
 */
export function ProviderButtons({ socialLayout = 'auto' }: ProviderButtonsProps): React.JSX.Element {
  const { socialProviders, redirectTo } = useAuth();
  const [activeProvider, setActiveProvider] = useState<string | undefined>();

  const resolvedSocialLayout = socialLayout === 'auto' ? 'vertical' : socialLayout;
  // Anthropic forbids starting a sign-in from a page reached with a code someone can forward, which is the CLI's page.
  const isCliRequest = redirectTo.startsWith('/auth/cli');
  const providers = socialProviders?.filter(
    (provider) => !(isCliRequest && getProviderId(provider) === claudeProviderId),
  );
  const isClaudeOffered = providers?.some((provider) => getProviderId(provider) === claudeProviderId) ?? false;

  return (
    <div
      className={cn(
        'gap-3',
        resolvedSocialLayout === 'grid' && 'grid grid-cols-2',
        resolvedSocialLayout === 'vertical' && 'flex flex-col',
        resolvedSocialLayout === 'horizontal' && 'flex flex-row flex-wrap *:data-[slot=button]:flex-1',
      )}
    >
      {providers?.map((provider) => (
        <ProviderButton
          key={getProviderId(provider)}
          provider={getProviderId(provider)}
          activeProvider={activeProvider}
          onActiveProviderChange={setActiveProvider}
          display={resolvedSocialLayout === 'vertical' ? 'full' : resolvedSocialLayout === 'grid' ? 'name' : 'icon'}
        />
      ))}
      {/* Anthropic: show the terms and the privacy policy before an account is made. */}
      {isClaudeOffered && (
        <p className='basis-full text-center text-xs text-muted-foreground'>
          By continuing, you agree to Tau&apos;s{' '}
          <a href={legalUrl('terms')} className={textLinkVariants({ underline: 'always' })}>
            Terms
          </a>{' '}
          and{' '}
          <a href={legalUrl('privacy')} className={textLinkVariants({ underline: 'always' })}>
            Privacy Policy
          </a>
          .
        </p>
      )}
    </div>
  );
}
