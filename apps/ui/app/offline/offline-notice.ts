/**
 * Tau's own offline notice (offline-first course review Q4 A): the one static page the service worker answers, only when
 * the navigation fails, for a page that needs what the device cannot reach (sign-in and connection hand-offs, imports,
 * a machine, a page whose route the precache refuses (`/convert`, a heavy family), the not-found page, any URL no page
 * claims). It is written by the build (`scripts/write-offline-notice.ts`) from the Home shell's stylesheets and theme
 * script, so it draws as Tau does and runs no app code: no hydration, so it can stand for any URL.
 *
 * It lives under `app/` so the stylesheet's source scan sees its classes. It imports only the copy module, so the build
 * script can read it before app aliases exist.
 */
/* oxlint-disable-next-line no-restricted-imports -- Read by a build script before app aliases exist. */
import { offlineHomeLabel, offlineRetryLabel, pageNeedsConnectionCopy } from '../lib/offline-copy.js';

const buttonBase =
  'touch-target inline-flex items-center justify-center gap-2 whitespace-nowrap text-sm font-medium transition-[box-shadow,transform] disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none shrink-0 [&_svg]:shrink-0 outline-none focus-visible:focus-outline aria-invalid:border-destructive max-md:active:scale-105 select-none active:opacity-80 trigger-open:inset-ring-[1.5px] trigger-open:inset-ring-(--trigger-open-ring)';
const buttonSize = "h-8 px-4 py-2 has-[>svg]:px-3 rounded-md [&_svg:not([class*='size-'])]:size-4";

/** The design system's default button (`buttonVariants()` of `@taucad/ui`, held equal by the notice's test). */
export const offlineNoticeRetryClass = `${buttonBase} primary-action shadow-xs ${buttonSize}`;

/** The design system's outline button (`buttonVariants({ variant: 'outline' })`). */
export const offlineNoticeHomeClass = `${buttonBase} border bg-background shadow-xs hover:bg-accent hover:text-accent-foreground trigger-open:bg-accent trigger-open:text-accent-foreground dark:bg-input/30 dark:border-input dark:hover:bg-input/60 dark:trigger-open:bg-input/60 ${buttonSize}`;

/**
 * The notice document.
 *
 * @param head - The app's stylesheets and its theme script (`clientFactsScript`), as the Home shell carries them, and
 *   the Home link (`appStartUrl`, which the worker answers from the Home shell offline).
 * @returns The HTML.
 */
export const renderOfflineNotice = (
  head: Readonly<{ stylesheets: readonly string[]; clientFactsScript: string; homeHref: string }>,
): string => {
  const [title, body] = pageNeedsConnectionCopy;
  const stylesheets = head.stylesheets.map((href) => `<link rel="stylesheet" href="${href}">`).join('');
  return [
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">',
    `<title>${title} · Tau</title><script>${head.clientFactsScript}</script>${stylesheets}</head>`,
    '<body class="bg-background text-foreground antialiased">',
    '<main class="flex min-h-svh items-center justify-center p-6">',
    '<section aria-labelledby="offline-title" class="flex max-w-sm flex-col items-center gap-4 text-center">',
    `<h1 id="offline-title" class="text-xl font-semibold">${title}</h1>`,
    `<p class="text-sm text-muted-foreground">${body}</p>`,
    '<div class="flex flex-wrap justify-center gap-2">',
    `<a href="" class="${offlineNoticeRetryClass}">${offlineRetryLabel}</a>`,
    `<a href="${head.homeHref}" class="${offlineNoticeHomeClass}">${offlineHomeLabel}</a>`,
    '</div></section></main></body></html>',
  ].join('');
};
