import { Copy, Check } from 'lucide-react';
import { CloseIcon } from '#components/close-icon.js';
import React, { useCallback, useState } from 'react';
import { Tooltip, TooltipContent, TooltipTrigger } from '#components/tooltip.js';
import { Button } from '#components/button.js';
import { useTickAnimation } from '#hooks/use-tick-animation.js';
import { copyText } from '#utils/clipboard.js';

/**
 * Properties of {@link CopyButton}.
 *
 * @public
 */
export type CopyButtonProperties = {
  /**
   * The function to get the text to copy.
   */
  readonly getText: () => Promise<string> | string;
  /**
   * The tooltip to display when the button is hovered.
   */
  readonly tooltip?: string;
  readonly tooltipContentProperties?: React.ComponentProps<typeof TooltipContent>;
  readonly readyToCopyText?: string;
  readonly copiedText?: string;
} & React.ComponentProps<typeof Button>;

/**
 * What happened, and what the person can do instead.
 *
 * A clipboard write is refused by the browser, not by us: a permission the
 * shell never granted, an insecure origin, a document that lost focus. None of
 * those are recoverable from here, and all of them leave the same way out —
 * select the text and copy it — so one sentence covers every rejection.
 */
const copyFailedLabel = 'Copy failed';
const copyFailedMessage = `${copyFailedLabel}. Select the text and copy it.`;

/**
 * Copy text to the clipboard from a button that confirms the copy with a tick, and reports a failed copy in its tooltip.
 *
 * @param props - The text getter, labels and button properties.
 * @returns The copy button.
 *
 * @public
 */
export function CopyButton({
  getText,
  size,
  tooltip = 'Copy',
  readyToCopyText = 'Copy',
  copiedText = 'Copied',
  tooltipContentProperties,
  ...properties
}: CopyButtonProperties): React.JSX.Element {
  /* One timer, two outcomes: the tick owns *how long* the button reports its
     last attempt, `outcome` owns *what* it reports, so a success and a failure
     can never be on screen together. */
  const { ticked, trigger } = useTickAnimation();
  const [outcome, setOutcome] = useState<'copied' | 'failed'>('copied');
  const iconOnly = size?.startsWith('icon') ?? false;
  const copied = ticked && outcome === 'copied';
  const failed = ticked && outcome === 'failed';

  /* The write starts inside the press, before any await, so a browser that needs the gesture still allows it; text
     still being made goes into a pending clipboard item (`copyText`). */
  const handleCopy = useCallback(async () => {
    try {
      const { isCopied } = await copyText(getText());
      setOutcome(isCopied ? 'copied' : 'failed');
    } catch {
      setOutcome('failed');
    }
    trigger();
  }, [getText, trigger]);

  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            size={size}
            variant='ghost'
            aria-label={iconOnly ? tooltip : undefined}
            onClick={handleCopy}
            {...properties}
          >
            {!iconOnly && (
              <span data-slot='label'>{failed ? copyFailedLabel : copied ? copiedText : readyToCopyText}</span>
            )}
            {/* Colour lives on the glyph, never the prose, and a refused copy is
                a soft error: the feature ramp, not destructive red (DESIGN). */}
            {failed ? (
              <CloseIcon className='size-3.5 text-feature' />
            ) : copied ? (
              <Check className='size-3.5 text-success' />
            ) : (
              <Copy className='size-3.5' />
            )}
          </Button>
        </TooltipTrigger>
        <TooltipContent {...tooltipContentProperties}>{failed ? copyFailedMessage : tooltip}</TooltipContent>
      </Tooltip>
      {failed ? (
        /* Announced, not just drawn: an icon-only Copy button has no label slot
           to change, and the glyph swap alone reaches nobody using a reader.
           Mounted with its text, which is what makes an alert speak. */
        <span role='alert' className='sr-only'>
          {copyFailedMessage}
        </span>
      ) : undefined}
    </>
  );
}
