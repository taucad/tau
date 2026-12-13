/**
 * The one media condition for "phone" (Mobile UI Policy, Rules 2, 10 and 14). A fine pointer is a phone under 768 px
 * wide, as before. A coarse pointer is a phone under 744 px wide or under 500 px tall: a phone held sideways (844×390,
 * 932×430, 667×375) is one, and a touch tablet, whose shorter side is 744 px or more, keeps the compact touch desktop in
 * either orientation. Tailwind's `max-md:` and `md:` variants (`@taucad/ui/styles/tokens.css`) draw from the same
 * condition and its complement, and a policy test holds them equal, so the component tree and its CSS never disagree.
 * Read it with `useIsMobile` (`@taucad/ui/hooks/use-mobile`); match it directly only where no React tree runs yet.
 *
 * @public
 *
 * @example <caption>Warm the layout a viewport will mount before React renders</caption>
 * ```typescript
 * import { phoneMediaQuery } from '@taucad/ui/utils/phone-viewport';
 *
 * const phone = globalThis.matchMedia(phoneMediaQuery).matches;
 * ```
 */
export const phoneMediaQuery =
  '(width < 48rem) and (not (pointer: coarse)), (pointer: coarse) and (width < 744px), (pointer: coarse) and (height < 500px)';
