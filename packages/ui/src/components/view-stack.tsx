import * as React from 'react';
import { ChevronLeft } from 'lucide-react';
import { cn } from '#utils/cn.js';
import { menuItemVariants, menuViewBackClass, menuViewEnterVariants } from '#components/menu.variants.js';

/*
 * The responsive view stack (UX policy §7): one surface whose list is replaced in place by a sub-view and restored by a
 * Back row, Escape, or Backspace in an empty search. It holds no host: the same views render in a popover, a menu or a
 * drawer, so pointer and touch see one pattern. The Left arrow is never bound to Back, because slider rows use it.
 */

/** Where a view was opened from, so a step back can return to it. */
type ViewStackEntry<V extends string> = {
  readonly view: V;
  /** The row that opened the view; focus returns to it on a step back. */
  readonly origin: HTMLElement | undefined;
  /** A key the host uses to restore its own highlight when the row is virtually focused (cmdk). */
  readonly returnKey: string | undefined;
};

/**
 * A view stack's state and its two moves.
 *
 * @public
 */
export type ViewStack<V extends string> = {
  /** The view on top. */
  readonly view: V;
  /** Views above the root; 0 at the root. */
  readonly depth: number;
  /** The open views above the root, bottom first. */
  readonly views: readonly V[];
  /** How the current view entered: `none` before any move, so the first paint does not slide. */
  readonly direction: 'forward' | 'back' | 'none';
  /** The key the last step back returned to, for a host that highlights rows itself. */
  readonly returnedTo: string | undefined;
  /**
   * Open a view on top. The origin defaults to the focused element.
   *
   * @param view - The view to open.
   * @param options - The row that opened it and a key to restore a virtual highlight.
   */
  readonly push: (view: V, options?: { readonly origin?: HTMLElement; readonly returnKey?: string }) => void;
  /**
   * Step back one view. Does nothing at the root.
   *
   * @returns Whether a view was closed.
   */
  readonly pop: () => boolean;
  /** Return to the root without moving focus. */
  readonly reset: () => void;
};

/**
 * Hold a stack of views over a root. A step back returns focus to the row that opened the view once the parent view
 * has rendered.
 *
 * @param root - The root view.
 * @returns The stack.
 * @public
 */
export function useViewStack<V extends string>(root: V): ViewStack<V> {
  const [entries, setEntries] = React.useState<ReadonlyArray<ViewStackEntry<V>>>([]);
  const [direction, setDirection] = React.useState<ViewStack<V>['direction']>('none');
  const [returnedTo, setReturnedTo] = React.useState<string | undefined>(undefined);
  const focusAfterPop = React.useRef<HTMLElement | undefined>(undefined);
  const entriesRef = React.useRef(entries);
  entriesRef.current = entries;

  React.useEffect(() => {
    const origin = focusAfterPop.current;
    focusAfterPop.current = undefined;
    if (origin?.isConnected) {
      origin.focus({ preventScroll: true });
    }
  }, [entries]);

  const push = React.useCallback<ViewStack<V>['push']>((view, options) => {
    const { activeElement } = document;
    const origin = options?.origin ?? (activeElement instanceof HTMLElement ? activeElement : undefined);
    setDirection('forward');
    setReturnedTo(undefined);
    setEntries((current) => [...current, { view, origin, returnKey: options?.returnKey }]);
  }, []);

  const pop = React.useCallback((): boolean => {
    const { current } = entriesRef;
    const top = current.at(-1);
    if (top === undefined) {
      return false;
    }
    focusAfterPop.current = top.origin;
    setDirection('back');
    setReturnedTo(top.returnKey);
    const next = current.slice(0, -1);
    entriesRef.current = next;
    setEntries(next);
    return true;
  }, []);

  const reset = React.useCallback(() => {
    entriesRef.current = [];
    setDirection('none');
    setReturnedTo(undefined);
    setEntries([]);
  }, []);

  return {
    view: entries.at(-1)?.view ?? root,
    depth: entries.length,
    views: entries.map((entry) => entry.view),
    direction,
    returnedTo,
    push,
    pop,
    reset,
  };
}

/**
 * A keydown handler that steps back on Backspace while the view's search is empty.
 *
 * @param query - The view's search text.
 * @param onBack - The step back; it returns whether a view was closed.
 * @returns The handler for the search's surface.
 * @public
 */
export const stepBackOnEmptySearch =
  (query: string, onBack: () => boolean | void) =>
  (event: React.KeyboardEvent): void => {
    if (event.key === 'Backspace' && query === '' && onBack() !== false) {
      event.preventDefault();
    }
  };

/**
 * The Back row's class: a list row, full width, muted.
 *
 * @public
 */
export const viewStackBackRowClass = cn(menuItemVariants({ highlight: 'focus' }), menuViewBackClass);

/**
 * The content of a Back row: a ChevronLeft and "Back". Hosts wrap it in their own row element (a button, a menu item, a
 * command item), so the row keeps the host's role and focus model, and name the row `Back to <parent>` for assistive
 * technology. The view's own name belongs to its group or heading, not to the Back row.
 *
 * @returns The row's content.
 * @public
 */
export function ViewStackBackContent(): React.JSX.Element {
  return (
    <>
      <ChevronLeft aria-hidden='true' className='size-3.5 shrink-0' />
      <span className='truncate'>Back</span>
    </>
  );
}

/**
 * A plain Back row for a host whose rows are buttons (a popover or drawer body).
 *
 * @param props - The parent's name for assistive technology, and the step back.
 * @returns The Back row.
 * @public
 */
export function ViewStackBack({
  parentLabel,
  onBack,
  className,
  ...properties
}: Omit<React.ComponentProps<'button'>, 'onClick'> & {
  /** Names where Back goes, as `Back to <parentLabel>`. */
  readonly parentLabel: string;
  readonly onBack: () => void;
}): React.JSX.Element {
  return (
    <button
      type='button'
      data-slot='view-stack-back'
      aria-label={`Back to ${parentLabel}`}
      className={cn(viewStackBackRowClass, className)}
      onClick={onBack}
      {...properties}
    >
      <ViewStackBackContent />
    </button>
  );
}

/**
 * The class a view enters with, from the stack's last move.
 *
 * @param direction - The stack's direction.
 * @returns The motion class; empty before any move.
 * @public
 */
export const viewStackEnterClass = (direction: ViewStack<string>['direction']): string =>
  menuViewEnterVariants({ direction });

/** A page pushed on a host: its id and how it takes Escape. */
type PushPageEntry = {
  readonly key: string;
  /**
   * Take an Escape pressed while this page is on top: close its search, step back a view, or close the page.
   *
   * @returns Whether the page used it; a page that did not leaves it to the host's surface.
   */
  readonly onEscape: () => boolean;
};

/**
 * A surface that shows pages pushed over its own content (OP19, OP93): the drawer a responsive menu opens in, or the
 * Settings page. A responsive picker or menu opened inside it pushes a page in place of a second drawer, at any depth.
 *
 * @public
 */
export type PushPageHost = {
  /** The element pages render into; the host hides its own content while one is open. */
  readonly layer: HTMLElement | undefined;
  /** The open pages' keys, bottom first. */
  readonly pages: readonly string[];
  /** Put a page on top. */
  readonly open: (entry: PushPageEntry) => void;
  /**
   * Take a page off, wherever it is.
   *
   * @param key - The page's key.
   * @param onRemoved - Runs once the page is off screen and the content under it shows again.
   */
  readonly remove: (key: string, onRemoved?: () => void) => void;
  /** Close the whole surface, for a page's Close; undefined where the page offers none (a drawer's sub-view). */
  readonly close: (() => void) | undefined;
  /** Whether choosing an option keeps its page open (Settings, OP93) rather than stepping back (a drawer). */
  readonly isKeptOnSelect: boolean;
};

const PushPageHostContext = React.createContext<PushPageHost | undefined>(undefined);

/**
 * The push host a responsive picker or menu renders its page into, if it is inside one.
 *
 * @returns The nearest host, or undefined.
 * @public
 */
export function usePushPageHost(): PushPageHost | undefined {
  return React.useContext(PushPageHostContext);
}

/**
 * Provide a push host to the content inside it.
 *
 * @public
 */
export const PushPageHostProvider = PushPageHostContext.Provider;

/**
 * Hold a push host's state. The surface renders an element with `layerRef` after its own content, marks itself with
 * `data-pushed` while `isPushed`, hides its other children then (see {@link pushPageHostClass}), and passes Escape to
 * `handleEscape` before it handles Escape itself.
 *
 * @param options - The surface's close, for a page's Close, and whether a choice keeps its page.
 * @returns The host, whether a page is open, the layer's ref and the Escape handler.
 * @public
 */
export function usePushPageHostState(
  options: { readonly close?: () => void; readonly isKeptOnSelect?: boolean } = {},
): {
  readonly host: PushPageHost;
  readonly isPushed: boolean;
  readonly layerRef: React.RefCallback<HTMLElement>;
  /** Hand an Escape to the page on top; it is prevented when a page used it. */
  readonly handleEscape: (event: Pick<KeyboardEvent, 'preventDefault'>) => boolean;
} {
  const { close, isKeptOnSelect = false } = options;
  const [layer, setLayer] = React.useState<HTMLElement | undefined>(undefined);
  const [entries, setEntries] = React.useState<readonly PushPageEntry[]>([]);
  const entriesRef = React.useRef(entries);
  entriesRef.current = entries;
  const open = React.useCallback((entry: PushPageEntry) => {
    setEntries((current) => [...current.filter((candidate) => candidate.key !== entry.key), entry]);
  }, []);
  /* What runs once a removed page is gone from the screen and the content under it shows again (its focus return). */
  const afterRemoval = React.useRef<Array<() => void>>([]);
  const remove = React.useCallback((key: string, onRemoved?: () => void) => {
    if (onRemoved) {
      afterRemoval.current.push(onRemoved);
    }
    setEntries((current) => current.filter((candidate) => candidate.key !== key));
  }, []);
  React.useEffect(() => {
    const pending = afterRemoval.current;
    afterRemoval.current = [];
    for (const run of pending) {
      run();
    }
  }, [entries]);
  const layerRef = React.useCallback<React.RefCallback<HTMLElement>>((node) => {
    setLayer(node ?? undefined);
  }, []);
  const handleEscape = React.useCallback((event: Pick<KeyboardEvent, 'preventDefault'>): boolean => {
    const top = entriesRef.current.at(-1);
    if (top?.onEscape()) {
      event.preventDefault();
      return true;
    }
    return false;
  }, []);
  const pages = React.useMemo(() => entries.map((entry) => entry.key), [entries]);
  const host = React.useMemo<PushPageHost>(
    () => ({ layer, pages, open, remove, close, isKeptOnSelect }),
    [layer, pages, open, remove, close, isKeptOnSelect],
  );
  return { host, isPushed: entries.length > 0, layerRef, handleEscape };
}

/**
 * The class a push host's element takes: while a page is open (`data-pushed`) its own children are hidden and only its
 * layer (`data-slot='push-page-layer'`) shows, so the page replaces the content in the same surface.
 *
 * @public
 */
export const pushPageHostClass = '[&[data-pushed]>:not([data-slot=push-page-layer])]:hidden';
