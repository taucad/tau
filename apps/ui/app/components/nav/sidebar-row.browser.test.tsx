import '#styles/global.css';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { commands } from 'vitest/browser';
import { SidebarRowActions, sidebarRowClass } from '#components/nav/sidebar-row.js';

declare module 'vitest/internal/browser' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Augments the installed browser command registry.
  interface BrowserCommands {
    subjectHasCoarsePointer(coarse: boolean): Promise<void>;
  }
}

/** A chat row with a trailing mark that gives its place to the actions once the row is reached. */
function ChatRow({ isMenuOpen }: { readonly isMenuOpen: boolean }): React.JSX.Element {
  return (
    <div className={sidebarRowClass(false)} style={{ position: 'relative', width: 240 }}>
      <a href='#chat'>Chat</a>
      <SidebarRowActions shouldReplaceStatus status={<span>mark</span>}>
        <button type='button' aria-label='More' aria-haspopup='menu' aria-expanded={isMenuOpen}>
          ⋯
        </button>
      </SidebarRowActions>
    </div>
  );
}

const statusDisplay = (): string => {
  const status = screen.getByText('mark').parentElement;
  if (!status) {
    throw new Error('The status has no wrapper');
  }
  return getComputedStyle(status).display;
};

describe('a sidebar row’s resting status under an open menu (S1, I7)', () => {
  afterEach(() => {
    cleanup();
  });

  it('should show the status at rest', () => {
    render(<ChatRow isMenuOpen={false} />);
    expect(statusDisplay()).toBe('flex');
  });

  it('should give the status’s place to the actions while the row’s menu is open, under a fine pointer', () => {
    render(<ChatRow isMenuOpen />);
    expect(matchMedia('(pointer: fine)').matches).toBe(true);
    expect(statusDisplay()).toBe('none');
  });

  it('should give the status’s place to the actions while the row has focus, under a fine pointer', () => {
    render(<ChatRow isMenuOpen={false} />);
    screen.getByRole('link', { name: 'Chat' }).focus();
    expect(statusDisplay()).toBe('none');
  });

  /* Last: Chromium keeps no fine pointer once touch emulation has been on, and this suite runs in its own browser. */
  it('should keep the status beside the open menu’s actions under a coarse pointer', async () => {
    await commands.subjectHasCoarsePointer(true);
    render(<ChatRow isMenuOpen />);
    expect(matchMedia('(pointer: fine)').matches).toBe(false);
    expect(statusDisplay()).toBe('flex');
  });
});
