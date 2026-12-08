import type CameraControlsImpl from 'camera-controls';

/** The HTML laid over the viewer that takes its own presses: comment pin heads and their cards. */
const overlaySelector = '[data-comment-ui]';

/**
 * Keeps a press that starts on HTML laid over the viewer from also turning the camera. The camera controls listen on
 * the viewer's whole pointer surface, and the overlay sits inside it, so a drag of a comment's pin head would otherwise
 * orbit the model under the pin as it moves. The controls are off for that press alone, and back on at its release.
 *
 * Attach it before the camera's input router: both listen in the capture phase, and the router must see the controls
 * as they are for the press.
 *
 * @param controls - The camera controls connected to the surface.
 * @param element - The pointer surface the controls are connected to.
 * @returns Detaches the guard and gives the controls back if a press was held.
 */
export const attachOverlayPressGuard = (
  controls: Pick<CameraControlsImpl, 'enabled'>,
  element: HTMLElement,
): (() => void) => {
  const { ownerDocument } = element;
  const capture = { capture: true } as const;
  let heldPointer: number | undefined;
  const release = (): void => {
    if (heldPointer === undefined) {
      return;
    }
    heldPointer = undefined;
    controls.enabled = true;
  };
  const onPointerDown = (event: PointerEvent): void => {
    if (
      heldPointer !== undefined ||
      !controls.enabled ||
      !(event.target instanceof Element) ||
      event.target.closest(overlaySelector) === null
    ) {
      return;
    }
    heldPointer = event.pointerId;
    controls.enabled = false;
  };
  const onPointerEnd = (event: PointerEvent): void => {
    if (event.pointerId === heldPointer) {
      release();
    }
  };
  element.addEventListener('pointerdown', onPointerDown, capture);
  ownerDocument.addEventListener('pointerup', onPointerEnd, capture);
  ownerDocument.addEventListener('pointercancel', onPointerEnd, capture);
  return () => {
    element.removeEventListener('pointerdown', onPointerDown, capture);
    ownerDocument.removeEventListener('pointerup', onPointerEnd, capture);
    ownerDocument.removeEventListener('pointercancel', onPointerEnd, capture);
    release();
  };
};
