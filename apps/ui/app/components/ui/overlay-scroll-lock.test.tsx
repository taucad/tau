// @vitest-environment jsdom
import * as React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@taucad/ui/components/dialog';
import { OverlayRoot } from '@taucad/ui/components/overlay-root';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@taucad/ui/components/select';

/*
 * S3 (I10): the modal scroll lock (`react-remove-scroll`, patched in tools/pnpm/patches) registers its non-passive
 * `wheel`, `touchmove` and `touchstart` listeners on the overlay root when the lock lives there. In WebKit, adding or
 * removing a non-passive `wheel` or `touchmove` listener on `document`, `window` or `<body>` re-resolves the whole
 * document on every dialog open and close. A document without an overlay root keeps the library's `document`
 * listeners.
 */

// jsdom has no `scrollIntoView`; Radix Select scrolls its selected item into view on open.
Element.prototype.scrollIntoView = vi.fn();

type ListenerCall = {
  readonly action: 'add' | 'remove';
  readonly target: EventTarget;
  readonly type: string;
  readonly listener: unknown;
  readonly passive: boolean;
};

const lockEvents = new Set(['wheel', 'touchmove', 'touchstart']);

/** Records every scroll-lock listener added to or removed from any event target. */
const recordLockListeners = (): ListenerCall[] => {
  const calls: ListenerCall[] = [];
  const isPassive = (options: unknown): boolean =>
    typeof options === 'object' && options !== null && 'passive' in options && options.passive === true;
  const add = EventTarget.prototype.addEventListener;
  const remove = EventTarget.prototype.removeEventListener;
  vi.spyOn(EventTarget.prototype, 'addEventListener').mockImplementation(function (
    this: EventTarget,
    ...arguments_: Parameters<EventTarget['addEventListener']>
  ) {
    const [type, listener, options] = arguments_;
    if (lockEvents.has(type)) {
      calls.push({ action: 'add', target: this, type, listener, passive: isPassive(options) });
    }
    add.apply(this, arguments_);
  });
  vi.spyOn(EventTarget.prototype, 'removeEventListener').mockImplementation(function (
    this: EventTarget,
    ...arguments_: Parameters<EventTarget['removeEventListener']>
  ) {
    const [type, listener, options] = arguments_;
    if (lockEvents.has(type)) {
      calls.push({ action: 'remove', target: this, type, listener, passive: isPassive(options) });
    }
    remove.apply(this, arguments_);
  });
  return calls;
};

const documentLevel = (target: EventTarget): boolean =>
  target === document || target === globalThis || target === document.body;

const blockingDocumentCalls = (calls: readonly ListenerCall[]): ListenerCall[] =>
  calls.filter(
    (call) => documentLevel(call.target) && !call.passive && (call.type === 'wheel' || call.type === 'touchmove'),
  );

/** The lock's own calls: non-passive. React's delegated listeners on a portal container are passive and permanent. */
const lockCalls = (calls: readonly ListenerCall[], target: EventTarget): ListenerCall[] =>
  calls.filter((call) => call.target === target && !call.passive);

/** Every lock listener added to `target` that was not removed again with the same type and function. */
const unremoved = (calls: readonly ListenerCall[], target: EventTarget): ListenerCall[] => {
  const open: ListenerCall[] = [];
  for (const call of lockCalls(calls, target)) {
    if (call.action === 'add') {
      open.push(call);
    } else {
      const index = open.findIndex((entry) => entry.type === call.type && entry.listener === call.listener);
      if (index !== -1) {
        open.splice(index, 1);
      }
    }
  }
  return open;
};

function TestDialog({ isOpen }: { readonly isOpen: boolean }): React.JSX.Element {
  return (
    <Dialog open={isOpen}>
      <DialogContent>
        <DialogTitle>Rename</DialogTitle>
        <DialogDescription>Give the project a new name.</DialogDescription>
      </DialogContent>
    </Dialog>
  );
}

function TestSelect({ isOpen }: { readonly isOpen: boolean }): React.JSX.Element {
  return (
    <Select open={isOpen} defaultValue='mm'>
      <SelectTrigger aria-label='Unit'>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value='mm'>Millimetres</SelectItem>
        <SelectItem value='in'>Inches</SelectItem>
      </SelectContent>
    </Select>
  );
}

const overlays = [
  { name: 'Dialog', Overlay: TestDialog, role: 'dialog' },
  { name: 'Select', Overlay: TestSelect, role: 'listbox' },
] as const;

/** Renders the overlay closed, opens it, then closes it, with or without the application's overlay root. */
const openAndClose = (
  Overlay: (properties: { readonly isOpen: boolean }) => React.JSX.Element,
  role: string,
  withRoot: boolean,
): { readonly calls: ListenerCall[]; readonly root: Element | undefined } => {
  const app = (open: boolean): React.JSX.Element => (
    <>
      <Overlay isOpen={open} />
      {withRoot ? <OverlayRoot /> : undefined}
    </>
  );
  const view = render(app(false));
  const root = document.querySelector('[data-slot="overlay-root"]') ?? undefined;
  const calls = recordLockListeners();
  view.rerender(app(true));
  expect(screen.getByRole(role)).toBeInTheDocument();
  view.rerender(app(false));
  expect(screen.queryByRole(role)).not.toBeInTheDocument();
  return { calls, root };
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('the modal scroll lock with an overlay root', () => {
  it.each(overlays)(
    'adds no non-passive wheel or touchmove listener to the document when a $name opens and closes',
    ({ Overlay, role }) => {
      const { calls } = openAndClose(Overlay, role, true);

      expect(blockingDocumentCalls(calls)).toEqual([]);
    },
  );

  it.each(overlays)(
    'locks scrolling on the overlay root and removes every listener when a $name closes',
    ({ Overlay, role }) => {
      const { calls, root } = openAndClose(Overlay, role, true);
      if (root === undefined) {
        throw new Error('The overlay root did not render.');
      }

      const added = lockCalls(calls, root)
        .filter((call) => call.action === 'add')
        .map((call) => call.type);
      expect(added).toEqual(expect.arrayContaining(['wheel', 'touchmove', 'touchstart']));
      expect(unremoved(calls, root)).toEqual([]);
    },
  );
});

describe('the modal scroll lock without an overlay root', () => {
  it.each(overlays)(
    'keeps the library listeners on the document when a $name opens and closes',
    ({ Overlay, role }) => {
      const { calls } = openAndClose(Overlay, role, false);

      const added = lockCalls(calls, document)
        .filter((call) => call.action === 'add')
        .map((call) => call.type);
      expect(added).toEqual(expect.arrayContaining(['wheel', 'touchmove', 'touchstart']));
      expect(unremoved(calls, document)).toEqual([]);
    },
  );
});
