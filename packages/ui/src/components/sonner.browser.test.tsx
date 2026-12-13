import '#components/select.browser.css';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { Toaster, toast } from '#components/sonner.js';

/* Characterization (app styling performance, S1): a toast's text takes the full row when the toast has a cancel button,
   and in a toaster narrower than 18rem it drops below the corner close button or the leading icon. */

afterEach(() => {
  act(() => {
    toast.dismiss();
  });
  cleanup();
});

beforeEach(async () => {
  await page.viewport(1280, 800);
});

const contentOf = async (title: string): Promise<HTMLElement> => {
  const titleElement = await screen.findByText(title);
  const content = titleElement.closest<HTMLElement>('[data-content]');
  expect(content).not.toBeNull();
  return content!;
};

function renderToaster({ width, hasCloseButton }: { readonly width: number; readonly hasCloseButton: boolean }): void {
  render(
    <Toaster
      theme='light'
      closeButton={hasCloseButton}
      style={{ '--width': `${width}px` } as React.CSSProperties}
      duration={Number.POSITIVE_INFINITY}
    />,
  );
}

describe('Toast content layout (characterization)', () => {
  it('sizes the text from a 10rem basis without a cancel button', async () => {
    renderToaster({ width: 356, hasCloseButton: true });
    act(() => {
      toast('Exported STEP', { action: { label: 'Open', onClick: () => undefined } });
    });
    expect(getComputedStyle(await contentOf('Exported STEP')).flexBasis).toBe('160px');
  });

  it('gives the text the full row beside a cancel button', async () => {
    renderToaster({ width: 356, hasCloseButton: true });
    act(() => {
      toast('Delete part?', { cancel: { label: 'Keep', onClick: () => undefined } });
    });
    expect(getComputedStyle(await contentOf('Delete part?')).flexBasis).toBe('100%');
  });

  it.each([
    { name: 'a wide toaster', width: 356, hasCloseButton: true, kind: 'success', value: '0px' },
    { name: 'a narrow toaster with neither', width: 260, hasCloseButton: false, kind: 'plain', value: '0px' },
    { name: 'a narrow toaster with a close button', width: 260, hasCloseButton: true, kind: 'plain', value: '32px' },
    { name: 'a narrow toaster with an icon', width: 260, hasCloseButton: false, kind: 'success', value: '32px' },
  ] as const)('pads the text top $value in $name', async ({ width, hasCloseButton, kind, value }) => {
    renderToaster({ width, hasCloseButton });
    act(() => {
      if (kind === 'success') {
        toast.success('Saved');
      } else {
        toast('Saved');
      }
    });
    expect(getComputedStyle(await contentOf('Saved')).paddingTop).toBe(value);
  });
});
