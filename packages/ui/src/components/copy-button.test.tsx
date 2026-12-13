/**
 * The shared Copy control, and the one thing it must never do: say "Copied"
 * when nothing was copied.
 *
 * The desktop shell denied `clipboard-sanitized-write`, so every write here
 * rejected with `NotAllowedError` while the button still ticked
 * (`docs/research/desktop-share-links-blueprint.md`, Finding 1). The permission
 * is granted now; these rows are what keeps the report honest when a write
 * fails for any other reason — a revoked permission, an insecure origin, a
 * `getText` that throws.
 */

import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '#components/tooltip.js';
import { CopyButton } from '#components/copy-button.js';
import { ControlSurface } from '#components/control-surface.js';

const clipboardDescriptor = Object.getOwnPropertyDescriptor(globalThis.navigator, 'clipboard');

/** Install a clipboard whose `writeText` answers however the row needs. */
const stubClipboard = (writeText: ((text: string) => Promise<void>) | undefined): void => {
  Object.defineProperty(globalThis.navigator, 'clipboard', {
    configurable: true,
    value: writeText === undefined ? undefined : { writeText: vi.fn(writeText) },
  });
};

const renderButton = (getText: () => Promise<string> | string): void => {
  render(
    <TooltipProvider>
      <CopyButton getText={getText} />
    </TooltipProvider>,
  );
};

afterEach(() => {
  if (clipboardDescriptor === undefined) {
    // oxlint-disable-next-line @typescript-eslint/no-dynamic-delete -- restoring jsdom's own absent property
    Reflect.deleteProperty(globalThis.navigator, 'clipboard');
  } else {
    Object.defineProperty(globalThis.navigator, 'clipboard', clipboardDescriptor);
  }
});

describe('CopyButton', () => {
  it.each(['icon', 'icon-xs', 'icon-dense', 'icon-lg'] as const)(
    'should keep %s icon-only with an accessible name',
    (size) => {
      render(
        <TooltipProvider>
          <CopyButton size={size} getText={() => 'value'} tooltip='Copy value' />
        </TooltipProvider>,
      );

      const button = screen.getByRole('button', { name: 'Copy value' });
      expect(within(button).queryByText('Copy')).not.toBeInTheDocument();
    },
  );

  it('should take the surface it sits on, as every button does (Mobile UI Policy, Rules 2-4)', () => {
    render(
      <TooltipProvider>
        <ControlSurface surface='content'>
          <CopyButton size='icon-xs' getText={() => 'value'} tooltip='Copy value' />
        </ControlSurface>
      </TooltipProvider>,
    );

    /* A 24px chip circle with a 44px target under a coarse pointer; from md up the class list adds nothing. */
    const { className } = screen.getByRole('button', { name: 'Copy value' });
    expect(className).toContain('touch-target');
    expect(className).toContain('max-md:size-6');
    expect(className).toContain('max-md:shape-round');
  });

  it('should write the text and report the copy when the clipboard accepts it', async () => {
    stubClipboard(async () => undefined);
    renderButton(async () => 'https://tau.new/invitations/tok_abcdef');

    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));

    expect(await screen.findByRole('button', { name: 'Copied' })).toBeDefined();
    expect(globalThis.navigator.clipboard.writeText).toHaveBeenCalledWith('https://tau.new/invitations/tok_abcdef');
  });

  it('should start the clipboard write inside the press, before any await', () => {
    stubClipboard(async () => undefined);
    renderButton(() => 'https://tau.new/s/x');

    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));

    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('https://tau.new/s/x');
  });

  it('should never report a copy when the clipboard write is rejected', async () => {
    stubClipboard(async () => {
      throw new DOMException('Write permission denied.', 'NotAllowedError');
    });
    renderButton(() => 'https://tau.new/invitations/tok_abcdef');

    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));

    expect(await screen.findByRole('button', { name: 'Copy failed' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Copied' })).toBeNull();
  });

  it('should announce the failure and name the way out of it', async () => {
    stubClipboard(async () => {
      throw new DOMException('Write permission denied.', 'NotAllowedError');
    });
    renderButton(() => 'https://tau.new/invitations/tok_abcdef');

    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Copy failed. Select the text and copy it.');
  });

  it('should report a failure when the context has no clipboard at all', async () => {
    /* An insecure origin has no `navigator.clipboard`. That used to be a
       `console.warn` behind an `isSecureContext` branch, with the tick shown
       anyway. */
    stubClipboard(undefined);
    renderButton(() => 'plain text');

    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));

    expect(await screen.findByRole('button', { name: 'Copy failed' })).toBeDefined();
  });
});
