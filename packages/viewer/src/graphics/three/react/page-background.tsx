import { createContext, useContext, useLayoutEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { Color } from 'three';
import { useThree } from '@react-three/fiber';
import { useViewerEnvironment } from '#environment/viewer-environment.jsx';
import { resolvePageBackdrop, setPageBackground } from '#graphics/three/page-background.js';
import { flatBackdrop, profileBackdrop, setSceneBackdrop } from '#graphics/three/ground/backdrop.js';

const PageBackgroundContext = createContext<Color | undefined>(undefined);

/**
 * Draw the page's colour behind the scene and share it with overlays.
 *
 * The viewer renders an opaque frame in the colour its page paints behind the canvas, so transmissive materials have
 * an opaque source of light (three.js recommends an opaque background over a transparent canvas for transmission).
 * The colour is resolved on mount, when the viewer's colour scheme or contrast changes, and when the document root's
 * class, style or theme attribute changes. It also publishes the scheme's backdrop gradient, which the composition
 * paints over the page colour and the ground shadow blends over.
 *
 * @param props - The canvas content.
 * @returns The content, with the resolved page colour in context for overlay scenes, which have no background.
 * @internal
 */
export function PageBackgroundProvider({ children }: { readonly children: ReactNode }): React.JSX.Element {
  const { scene, gl, invalidate } = useThree();
  const { colorScheme, isHighContrast } = useViewerEnvironment();
  const [page, setPage] = useState<Color | undefined>(undefined);

  useLayoutEffect(() => {
    const canvas = gl.domElement;
    const update = (): void => {
      const next = resolvePageBackdrop(canvas);
      setPage((current) => (current?.equals(next) ? current : next));
    };
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });
    return () => {
      observer.disconnect();
    };
  }, [gl, colorScheme, isHighContrast]);

  useLayoutEffect(() => {
    if (setPageBackground(scene, page)) {
      invalidate();
    }
    return () => {
      setPageBackground(scene, undefined);
    };
  }, [scene, page, invalidate]);

  // The scheme's gradient behind the scene; high contrast keeps the flat page colour.
  useLayoutEffect(() => {
    const backdrop =
      page === undefined ? undefined : isHighContrast ? flatBackdrop(page) : profileBackdrop(colorScheme);
    if (setSceneBackdrop(scene, backdrop)) {
      invalidate();
    }
    return () => {
      setSceneBackdrop(scene, undefined);
    };
  }, [scene, page, colorScheme, isHighContrast, invalidate]);

  return <PageBackgroundContext.Provider value={page}>{children}</PageBackgroundContext.Provider>;
}

/**
 * The opaque page colour the viewer draws behind its scene, in the linear working colour space.
 *
 * @returns The colour, or `undefined` before it is resolved or outside a viewer canvas.
 * @internal
 */
export const usePageBackground = (): Color | undefined => useContext(PageBackgroundContext);
