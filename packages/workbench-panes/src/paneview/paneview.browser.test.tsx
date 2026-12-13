import '#styles/panes.browser.css';
import { cleanup, render, screen } from '@testing-library/react';
import type { IPaneviewPanelProps, PaneviewReadyEvent } from 'dockview-react';
import { afterEach, describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import { Paneview } from '#paneview/paneview.jsx';
import { PaneviewHeader } from '#paneview/paneview-header.jsx';

/*
 * A section's collapsed body is clipped by Dockview and must also leave the accessibility and focus tree (I6): it
 * computes `visibility: hidden` while its header is closed, and inherits again once the header opens.
 */

afterEach(() => {
  cleanup();
});

function SectionHeader({ api, title }: IPaneviewPanelProps): React.JSX.Element {
  return <PaneviewHeader api={api} title={title} />;
}

function SectionBody({ params }: IPaneviewPanelProps<{ text: string }>): React.JSX.Element {
  return <button type='button'>{params.text}</button>;
}

function renderSections(): void {
  render(
    <div style={{ width: 320, height: 480 }}>
      <Paneview
        components={{ body: SectionBody }}
        headerComponents={{ header: SectionHeader }}
        onReady={({ api }: PaneviewReadyEvent) => {
          for (const id of ['first', 'second']) {
            api.addPanel({
              id,
              title: id,
              component: 'body',
              headerComponent: 'header',
              headerSize: 40,
              isExpanded: true,
              params: { text: `${id} body control` },
            });
          }
        }}
      />
    </div>,
  );
}

const bodyOf = (control: HTMLElement): HTMLElement => control.closest<HTMLElement>('.dv-pane-body')!;

describe('Paneview collapsed sections', () => {
  it('hides a closed section body and everything in it, and leaves an open one visible', async () => {
    renderSections();
    const first = await screen.findByRole('button', { name: 'first body control' });
    const second = screen.getByRole('button', { name: 'second body control' });
    expect(getComputedStyle(bodyOf(first)).visibility).toBe('visible');

    await userEvent.click(screen.getByRole('button', { name: 'first' }));
    expect(document.querySelector('[data-slot=paneview-header][data-state=closed]')).not.toBeNull();
    expect(getComputedStyle(bodyOf(first)).visibility).toBe('hidden');
    expect(getComputedStyle(first).visibility).toBe('hidden');
    expect(getComputedStyle(bodyOf(second)).visibility).toBe('visible');
    expect(getComputedStyle(second).visibility).toBe('visible');

    await userEvent.click(screen.getByRole('button', { name: 'first' }));
    expect(getComputedStyle(bodyOf(first)).visibility).toBe('visible');
  });
});
