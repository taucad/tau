import { useCallback, useEffect, useRef } from 'react';

/**
 * Marks portalled UI that belongs to a composer, such as its menus, popovers and drawers. Focus
 * inside a marked element counts as still being in the composer, so any new composer control with
 * portalled content carries it.
 */
export const focusTrapAttribute = 'data-chat-textarea-focustrap';

/** Whether an element is the composer, inside it, or inside UI marked as its own. */
const isComposerOwned = (element: Element, container: HTMLElement): boolean => {
  if (container.contains(element)) {
    return true;
  }
  // Marked UI counts, but not the controls of another composer on the page.
  const otherComposer = element.closest('[data-chat-composer]');
  return element.closest(`[${focusTrapAttribute}]`) !== null && (!otherComposer || otherComposer.contains(container));
};

/** Whether a focus target takes typing: the editor, or a field in the composer's own UI. */
// oxlint-disable-next-line @typescript-eslint/no-restricted-types -- DOM event target
const isTextEntry = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable || target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement);

/**
 * Whether a composer's menu, popover or drawer is open: a press outside it dismisses that, not the
 * composer. Those are portalled out of every composer; the marked triggers inside one are not. One
 * still animating closed is already dismissed.
 */
const hasOpenSurface = (): boolean =>
  [...document.querySelectorAll(`[${focusTrapAttribute}]:not([data-state="closed"])`)].some(
    (element) => !element.closest('[data-chat-composer]'),
  );

/**
 * Reports when the user has left a composer, so an edit box can close. Leaving means focus moved to
 * something outside the composer and its marked UI. A press inside that leaves focus nowhere does
 * not count: WebKit never focuses a pressed button, and a drawer opened by one keeps focus out of
 * itself, so focus falls to the body while the user is still working in the composer. The next
 * press or focus outside then counts as leaving, unless the press dismisses one of the composer's
 * own open surfaces.
 *
 * A press outside also leaves while a control of the composer, not its editor, holds focus. A send
 * leaves unless the editor still holds focus after it (`handleRelease`).
 *
 * @param options - The composer's container and the callback to run when the user leaves it.
 * @returns The container's blur handler, and the handler a finished send calls.
 */
export function useComposerExit({
  containerReference,
  onExit,
}: {
  // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- React ref object
  readonly containerReference: React.RefObject<HTMLElement | null>;
  readonly onExit?: () => void;
}): { readonly handleBlur: () => void; readonly handleRelease: () => void } {
  const onExitReference = useRef(onExit);
  const wasPressedInside = useRef(false);
  /* Focus fell to the body after a press inside: the user has not left yet. */
  const isAwaitingNextTouch = useRef(false);
  const isTracked = onExit !== undefined;

  useEffect(() => {
    onExitReference.current = onExit;
  });

  useEffect(() => {
    if (!isTracked) {
      return undefined;
    }
    // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- DOM event target
    const isOwned = (target: EventTarget | null): boolean => {
      const container = containerReference.current;
      return container !== null && target instanceof Element && isComposerOwned(target, container);
    };
    const leave = (): void => {
      isAwaitingNextTouch.current = false;
      onExitReference.current?.();
    };
    const handlePointerDown = (event: PointerEvent): void => {
      const isPressInside = isOwned(event.target) || hasOpenSurface();
      /* A press on the editor focuses it, so no blur after it can be that press leaving focus nowhere: tapping to move
       * the caret and then the keyboard's Done leaves, as it does after the tap that first focused the editor. */
      wasPressedInside.current = isPressInside && !isTextEntry(event.target);
      if (isPressInside) {
        return;
      }
      /* WebKit moves no focus for a press on something that takes none, so a control of the composer that holds focus
       * (Dictation's microphone after a dictation, a trigger a closed drawer handed focus back to, the box itself after
       * a send) would keep it unfolded under a press outside. Typing in the editor is not left this way: the keyboard is
       * still up. */
      const { activeElement } = document;
      if (isAwaitingNextTouch.current || (isOwned(activeElement) && !isTextEntry(activeElement))) {
        leave();
      }
    };
    const handleFocusIn = (event: FocusEvent): void => {
      /* A press that put the caret in the editor is spent: a later blur with no press before it (the keyboard's Done,
       * or the keyboard dismissed by the system) leaves the composer rather than waiting for the next touch. */
      if (isTextEntry(event.target) && isOwned(event.target)) {
        wasPressedInside.current = false;
      }
      if (!isAwaitingNextTouch.current) {
        return;
      }
      if (isOwned(event.target)) {
        isAwaitingNextTouch.current = false;
      } else {
        leave();
      }
    };
    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('focusin', handleFocusIn, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('focusin', handleFocusIn, true);
    };
  }, [containerReference, isTracked]);

  const handleBlur = useCallback((): void => {
    // Check after the focus change settles, so portalled UI has had the chance to take focus.
    requestAnimationFrame(() => {
      const container = containerReference.current;
      const { activeElement } = document;
      if (!container || (activeElement && isComposerOwned(activeElement, container))) {
        return;
      }
      if ((activeElement === null || activeElement === document.body) && wasPressedInside.current) {
        isAwaitingNextTouch.current = true;
        return;
      }
      onExitReference.current?.();
    });
  }, [containerReference]);

  /* A send ends the person's turn at the composer: Send takes no focus in WebKit, and a locked editor hands its focus
   * to the box, so neither the press nor the box's focus may hold the composer as if the person were still in it. */
  const handleRelease = useCallback((): void => {
    // After the unlock settles, so an editor the send left focused is seen as such.
    requestAnimationFrame(() => {
      const container = containerReference.current;
      const { activeElement } = document;
      if (!container || (activeElement && isTextEntry(activeElement) && isComposerOwned(activeElement, container))) {
        return;
      }
      wasPressedInside.current = false;
      isAwaitingNextTouch.current = false;
      if (activeElement instanceof HTMLElement && isComposerOwned(activeElement, container)) {
        // Its blur leaves, through `handleBlur`.
        activeElement.blur();
        return;
      }
      onExitReference.current?.();
    });
  }, [containerReference]);

  return { handleBlur, handleRelease };
}
