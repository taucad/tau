import { useSyncExternalStore } from 'react';
import { Topic } from '@taucad/events';
import {
  onWebGpuCanvasLoss,
  probeWebGpuSupportWithin,
  resolveGraphicsBackendPreference,
} from '@taucad/viewer/graphics/graphics-backend';
import type { GraphicsBackendPreference } from '@taucad/viewer/graphics/graphics-settings';

/**
 * Whether this page's viewer can draw a field view: a field is ray-marched by a WebGPU shader, so it needs the
 * viewer on WebGPU. Where it cannot (no adapter, the WebGL preference, or a lost WebGPU canvas), the workbench takes
 * the next view it can read, which for a field kernel is its meshed `model` view (blueprint WP-13, ruling Q13
 * option A). Until the adapter probe answers, the page is taken to draw fields where it offers WebGPU at all, which
 * is where they almost always answer; the answer then corrects the choice.
 */
type Support = {
  preference: GraphicsBackendPreference;
  adapter: boolean | undefined;
  drawable: boolean;
};

const hasWebGpuEntry = (): boolean => typeof navigator !== 'undefined' && 'gpu' in navigator;

const support: Support = {
  preference: 'webgpu',
  adapter: undefined,
  drawable: hasWebGpuEntry(),
};
const changes = new Topic<void>({ name: 'FieldViewSupport.changes' });
let probing = false;

const settle = (): void => {
  const adapter = support.adapter ?? hasWebGpuEntry();
  const drawable = resolveGraphicsBackendPreference(support.preference, adapter) === 'webgpu';
  if (drawable === support.drawable) {
    return;
  }
  support.drawable = drawable;
  changes.emit();
};

const probe = (): void => {
  if (probing || typeof navigator === 'undefined') {
    return;
  }
  probing = true;
  onWebGpuCanvasLoss(() => {
    support.adapter = false;
    settle();
  });
  // async-iife: bootstrap -- the probe never rejects; its answer only corrects the choice.
  void (async () => {
    const adapter = await probeWebGpuSupportWithin();
    support.adapter = support.adapter === false ? false : adapter;
    settle();
  })();
};

/**
 * Whether the viewer can draw a field view now. Starts the page's adapter probe on first use.
 *
 * @returns Whether a field view is drawable on this page.
 */
export function canDrawFieldView(): boolean {
  probe();
  return support.drawable;
}

/**
 * Follow changes of {@link canDrawFieldView}.
 *
 * @param listener - Called when the answer changes.
 * @returns A function that stops following.
 */
export function subscribeFieldViewSupport(listener: () => void): () => void {
  probe();
  return changes.subscribe(listener);
}

/**
 * Record the viewer's backend preference (the `webGpu` flag and the `?graphicsBackend=` override): with `webgl`, no
 * field view is drawable whatever the adapter says.
 *
 * @param preference - The preference the viewer environment resolved.
 */
export function setFieldViewBackendPreference(preference: GraphicsBackendPreference): void {
  support.preference = preference;
  settle();
}

/**
 * {@link canDrawFieldView} for a component, re-rendering when it changes.
 *
 * @returns Whether a field view is drawable on this page.
 */
export function useFieldViewDrawable(): boolean {
  return useSyncExternalStore(subscribeFieldViewSupport, canDrawFieldView, () => true);
}
