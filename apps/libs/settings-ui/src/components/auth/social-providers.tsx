import { getProviderName } from '@better-auth-ui/core';
import type { AuthSocialProvider } from '@better-auth-ui/core';
import { providerIcons } from '@better-auth-ui/react';
import { SvgIcon } from '@taucad/ui-kit/icons/svg-icon';

type ProviderIcon = React.ComponentType<React.SVGProps<SVGSVGElement>>;

/* The ids the API registers (`apps/libs/api-auth/src/config/oidc-sign-in.ts`). */
export const chatgptProviderId = 'chatgpt';
export const claudeProviderId = 'claude';

/** OpenAI's mark in the text colour, which is both of its approved button styles. */
const ChatgptIcon: ProviderIcon = (props) => <SvgIcon {...props} id='openai' />;
/** Claude's mark in its own colour, the only one Anthropic allows on a sign-in button. */
const ClaudeIcon: ProviderIcon = (props) => <SvgIcon {...props} id='claude' />;

/** The providers better-auth-ui does not know. */
const oidcProviders = new Map<string, { readonly name: string; readonly Icon: ProviderIcon }>([
  [chatgptProviderId, { name: 'ChatGPT', Icon: ChatgptIcon }],
  [claudeProviderId, { name: 'Claude', Icon: ClaudeIcon }],
]);

/**
 * Whether the provider is one Tau knows only by its ID token. That token soon expires and Tau keeps no way to renew it,
 * so the linked account's details cannot be read back from the provider.
 *
 * @param provider - The Better Auth provider id.
 * @returns `true` for ChatGPT and Claude.
 */
export const isOidcProvider = (provider: string): boolean => oidcProviders.has(provider);

/**
 * How a provider is named and drawn, whether better-auth-ui knows it or not.
 *
 * @param provider - The Better Auth provider id.
 * @returns Its display name, and its mark when one exists.
 */
export const socialProviderDisplay = (provider: string): { readonly name: string; readonly Icon?: ProviderIcon } =>
  oidcProviders.get(provider) ?? {
    name: getProviderName(provider),
    Icon: (providerIcons as Readonly<Record<string, ProviderIcon | undefined>>)[provider],
  };

/**
 * The providers this deployment offers, in button order. The optional ones need keys on the API, and each flag says the
 * API has them.
 *
 * @param enabled - Which optional providers are on.
 * @returns The providers.
 */
export const offeredSocialProviders = (enabled: {
  readonly apple: boolean;
  readonly chatgpt: boolean;
  readonly claude: boolean;
}): AuthSocialProvider[] => [
  'github',
  'google',
  ...(enabled.apple ? (['apple'] as const) : []),
  ...(enabled.chatgpt ? [{ id: chatgptProviderId, label: 'ChatGPT' }] : []),
  ...(enabled.claude ? [{ id: claudeProviderId, label: 'Claude' }] : []),
];
