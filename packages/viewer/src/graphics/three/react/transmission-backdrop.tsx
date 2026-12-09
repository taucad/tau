import { useLayoutEffect } from 'react';
import { useThree } from '@react-three/fiber';
import { useViewerEnvironment } from '#environment/viewer-environment.jsx';
import { resolvePageBackdrop, setTransmissionBackdrop } from '#graphics/three/transmission-backdrop.js';

/**
 * Keep the scene's transmission backdrop equal to the colour the page paints behind the canvas.
 *
 * Resolved on mount, when the viewer's colour scheme or contrast changes, and when the document root's class, style
 * or theme attribute changes (a theme switch that the embedder applies after the viewer re-renders).
 *
 * @returns Nothing; the component only owns `scene.userData.transmissionBackdrop`.
 * @internal
 */
export function TransmissionBackdrop(): undefined {
  const { scene, gl, invalidate } = useThree();
  const { colorScheme, isHighContrast } = useViewerEnvironment();

  useLayoutEffect(() => {
    const canvas = gl.domElement;
    const update = (): void => {
      if (setTransmissionBackdrop(scene, resolvePageBackdrop(canvas))) {
        invalidate();
      }
    };
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'style', 'data-theme'],
    });
    return () => {
      observer.disconnect();
      setTransmissionBackdrop(scene, undefined);
    };
  }, [scene, gl, invalidate, colorScheme, isHighContrast]);

  return undefined;
}
