// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { hydrateRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '#components/dialog.js';
import { OverlayBackdrop } from '#components/overlay-backdrop.js';
import { OverlayPortal, OverlayRoot } from '#components/overlay-root.js';
import { SidebarRevealLayer } from '#components/sidebar-reveal.js';
import type { SidebarRevealValue } from '#components/sidebar-reveal.js';
import { useOverlayContainer } from '#hooks/responsive-surface.js';

/*
 * B1 (I4): a document whose first render already has an overlay open (a settings deep link) hydrates without a
 * mismatch, the overlay ends up in the overlay root, and no commit adds a node to `<body>`, during hydration or after.
 */

let hydrated: Root | undefined;
let host: HTMLElement | undefined;

afterEach(() => {
  act(() => {
    hydrated?.unmount();
  });
  host?.remove();
  hydrated = undefined;
  host = undefined;
});

/**
 * Render on a server: no `document`, as in the document request handler.
 *
 * @param app - The application.
 * @returns The server's markup.
 */
const renderOnServer = (app: React.ReactNode): string => {
  vi.stubGlobal('document', undefined);
  try {
    return renderToString(app);
  } finally {
    vi.unstubAllGlobals();
  }
};

type Hydration = {
  readonly root: HTMLElement;
  readonly recoverableErrors: readonly unknown[];
  readonly bodyMutations: readonly MutationRecord[];
};

/**
 * Server-render the application with the overlay root after it, put the markup in the document and hydrate it,
 * recording recoverable errors and every child added to or removed from `<body>`.
 *
 * @param app - The application, with an overlay open in its first render.
 * @returns The overlay root, the recoverable errors and the `<body>` mutations.
 */
const serverRenderThenHydrate = async (app: React.ReactNode): Promise<Hydration> => {
  const tree = (
    <>
      <main>{app}</main>
      <OverlayRoot />
    </>
  );
  host = document.createElement('div');
  host.innerHTML = renderOnServer(tree);
  document.body.append(host);

  const recoverableErrors: unknown[] = [];
  const observer = new MutationObserver(() => undefined);
  observer.observe(document.body, { childList: true });
  await act(async () => {
    hydrated = hydrateRoot(host!, tree, {
      onRecoverableError(error) {
        recoverableErrors.push(error);
      },
    });
  });
  const bodyMutations = observer.takeRecords();
  observer.disconnect();

  const root = host.querySelector<HTMLElement>('[data-slot="overlay-root"]');
  if (root === null) {
    throw new Error('The overlay root did not render.');
  }
  return { root, recoverableErrors, bodyMutations };
};

const reveal: SidebarRevealValue = {
  setInset: () => undefined,
  setLayer: () => undefined,
  startDrag: () => undefined,
  takeDragClick: () => false,
};

/** The backdrop as a menu renders it: beside its surface, in the surface's container. */
function MenuBackdrop(): React.JSX.Element {
  const container = useOverlayContainer();
  return <OverlayBackdrop container={container} />;
}

describe('an overlay open in the first render', () => {
  it('hydrates a dialog into the overlay root without a mismatch or a <body> write', async () => {
    const { root, recoverableErrors, bodyMutations } = await serverRenderThenHydrate(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Settings</DialogTitle>
          <DialogDescription>General</DialogDescription>
        </DialogContent>
      </Dialog>,
    );

    expect(recoverableErrors).toEqual([]);
    expect(root.querySelector('[role="dialog"]')).not.toBeNull();
    expect(bodyMutations).toEqual([]);
  });

  it('hydrates an OverlayPortal into the overlay root without a mismatch or a <body> write', async () => {
    const { root, recoverableErrors, bodyMutations } = await serverRenderThenHydrate(
      <OverlayPortal>
        <div data-testid='portalled'>Tip</div>
      </OverlayPortal>,
    );

    expect(recoverableErrors).toEqual([]);
    expect(root.querySelector('[data-testid="portalled"]')).not.toBeNull();
    expect(bodyMutations).toEqual([]);
  });

  it('hydrates a menu backdrop into the overlay root without a mismatch or a <body> write', async () => {
    const { root, recoverableErrors, bodyMutations } = await serverRenderThenHydrate(<MenuBackdrop />);

    expect(recoverableErrors).toEqual([]);
    expect(root.querySelector('[data-slot="overlay-backdrop"]')).not.toBeNull();
    expect(bodyMutations).toEqual([]);
  });

  it('hydrates the phone sidebar layer into the overlay root without a mismatch or a <body> write', async () => {
    const { root, recoverableErrors, bodyMutations } = await serverRenderThenHydrate(
      <SidebarRevealLayer isOpen reveal={reveal} side='left' onOpenChange={() => undefined}>
        <nav>Projects</nav>
      </SidebarRevealLayer>,
    );

    expect(recoverableErrors).toEqual([]);
    expect(root.querySelector('[data-slot="sidebar"]')).not.toBeNull();
    expect(bodyMutations).toEqual([]);
    expect(document.activeElement).toBe(root.querySelector('[data-slot="sidebar-panel"]'));
  });
});

describe('a document without an overlay root', () => {
  it('hydrates without a mismatch and portals into <body> once hydrated', async () => {
    const app = (
      <OverlayPortal>
        <div data-testid='portalled'>Tip</div>
      </OverlayPortal>
    );
    host = document.createElement('div');
    host.innerHTML = renderOnServer(app);
    document.body.append(host);

    const recoverableErrors: unknown[] = [];
    await act(async () => {
      hydrated = hydrateRoot(host!, app, {
        onRecoverableError(error) {
          recoverableErrors.push(error);
        },
      });
    });

    expect(recoverableErrors).toEqual([]);
    const portalled = document.querySelector('[data-testid="portalled"]');
    expect(portalled?.parentElement).toBe(document.body);
  });
});
