import { describe, expect, it } from 'vitest';
import type CameraControlsImpl from 'camera-controls';
import { attachOverlayPressGuard } from '#graphics/three/controls/overlay-press-guard.js';

const press = (target: Element, type: string, pointerId = 1): void => {
  const event = new Event(type, { bubbles: true }) as PointerEvent;
  Object.defineProperty(event, 'pointerId', { value: pointerId });
  target.dispatchEvent(event);
};

const setup = (): {
  controls: Pick<CameraControlsImpl, 'enabled'>;
  surface: HTMLElement;
  head: HTMLElement;
  canvas: HTMLElement;
} => {
  const surface = document.createElement('div');
  const canvas = document.createElement('canvas');
  const overlay = document.createElement('div');
  overlay.dataset['commentUi'] = '';
  const head = document.createElement('button');
  overlay.append(head);
  surface.append(canvas, overlay);
  document.body.append(surface);
  const controls: Pick<CameraControlsImpl, 'enabled'> = { enabled: true };
  return { controls, surface, head, canvas };
};

describe('attachOverlayPressGuard', () => {
  it('should keep a press on a comment pin head from the camera until its release', () => {
    const { controls, surface, head } = setup();
    attachOverlayPressGuard(controls, surface);
    press(head, 'pointerdown');
    expect(controls.enabled).toBe(false);
    press(head, 'pointerup', 2);
    expect(controls.enabled).toBe(false);
    press(document.body, 'pointerup');
    expect(controls.enabled).toBe(true);
  });

  it('should leave a press on the model, and controls another tool turned off, alone', () => {
    const { controls, surface, head, canvas } = setup();
    const detach = attachOverlayPressGuard(controls, surface);
    press(canvas, 'pointerdown');
    expect(controls.enabled).toBe(true);
    controls.enabled = false;
    press(head, 'pointerdown');
    press(head, 'pointerup');
    expect(controls.enabled).toBe(false);
    controls.enabled = true;
    press(head, 'pointerdown');
    detach();
    expect(controls.enabled).toBe(true);
  });
});
