import { useCallback } from 'react';
import type { ViewerFrameRateLimit } from '@taucad/viewer/graphics/graphics-settings';
import { cookieName } from '@taucad/ui-core/constants/cookie.constants';
import { useCookie } from '#hooks/use-cookie.js';

/**
 * This device's Frame rate setting for kinematic playback: Native (every display refresh) unless the person chose
 * 60 fps. It is device-local, like the graphics backend: the refresh rate belongs to this computer's display.
 *
 * @returns The setting and its setter.
 */
export function useViewerFrameRate(): readonly [ViewerFrameRateLimit, (next: ViewerFrameRateLimit) => void] {
  const [stored, setStored] = useCookie<ViewerFrameRateLimit>(cookieName.viewerFrameRate, 'native');
  const setFrameRate = useCallback(
    (next: ViewerFrameRateLimit) => {
      setStored(next);
    },
    [setStored],
  );
  return [stored === '60' ? '60' : 'native', setFrameRate];
}
