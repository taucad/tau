import type * as React from 'react';
import { Info } from 'lucide-react';
import { ButtonBase } from '#components/button-base.js';
import { Tooltip, TooltipContent, TooltipTrigger } from '#components/tooltip.js';
import { useIsInsideInteractiveHost } from '#hooks/interactive-host.js';
import { cn } from '#utils/cn.js';

/**
 * Properties of {@link InfoTooltip}.
 *
 * @public
 *
 * @example <caption>Type a wrapper's properties</caption>
 * ```typescript
 * import type { InfoTooltipProperties } from '@taucad/ui/components/info-tooltip';
 *
 * export type SettingInfoProperties = Omit<InfoTooltipProperties, 'label'> & { readonly setting: string };
 * ```
 */
export type InfoTooltipProperties = {
  /** What the tooltip explains. */
  readonly children: React.ReactNode;
  /** The trigger's accessible name, naming what it explains: `About autosave`. */
  readonly label?: string;
  /** The glyph inside the trigger; an `Info` icon by default. Mark a custom icon `aria-hidden`. */
  readonly icon?: React.ReactNode;
  /** The side of the trigger the tooltip opens on. */
  readonly side?: React.ComponentProps<typeof TooltipContent>['side'];
  /** Classes for the trigger. */
  readonly className?: string;
  /** Classes for the tooltip content, such as a wider box for a paragraph. */
  readonly contentClassName?: string;
};

/**
 * A glyph that explains its neighbour in a tooltip. The glyph is a real button with an accessible name, so the
 * explanation is reachable by keyboard (focus opens it) and by touch (a tap focuses it) on every screen size.
 *
 * Inside a dropdown menu the row is already the control, so there the glyph renders as plain content beside the row's
 * text, opens on hover only and is hidden on small screens, as a nested button would be a second control in one row.
 * A tooltip needs a `TooltipProvider` above it, as every `Tooltip` does.
 *
 * @public
 * @param properties - The explanation, the trigger's name and glyph, and classes.
 * @returns The trigger with its tooltip.
 *
 * @example <caption>Explain a setting</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { InfoTooltip } from '@taucad/ui/components/info-tooltip';
 *
 * export const example = createElement(InfoTooltip, { label: 'About autosave' }, 'Saves every change as you type.');
 * ```
 */
export function InfoTooltip({
  children,
  label = 'More information',
  icon,
  side,
  className,
  contentClassName,
}: InfoTooltipProperties): React.JSX.Element {
  const isInsideInteractiveHost = useIsInsideInteractiveHost();
  const glyph = icon ?? <Info aria-hidden className={isInsideInteractiveHost ? 'size-4' : 'size-3.5'} />;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {isInsideInteractiveHost ? (
          <span
            data-slot='info-tooltip'
            className={cn(
              'flex items-center justify-center text-foreground/50 hover:text-foreground/70 max-md:hidden',
              className,
            )}
          >
            {glyph}
          </span>
        ) : (
          <ButtonBase
            data-slot='info-tooltip'
            aria-label={label}
            className={cn(
              /* A touch host (Rule 1): its reach is the layout's to set (`touch-reach-*`, a bar's `touch-gap-*`), so
                 neighbouring glyphs in a dense table never overlap. */
              'inline-flex size-6 shrink-0 touch-target items-center justify-center rounded-sm text-muted-foreground hover:text-foreground',
              className,
            )}
          >
            {glyph}
          </ButtonBase>
        )}
      </TooltipTrigger>
      <TooltipContent side={side} className={contentClassName}>
        {children}
      </TooltipContent>
    </Tooltip>
  );
}
