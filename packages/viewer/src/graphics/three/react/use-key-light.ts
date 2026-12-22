import { useLayoutEffect, useMemo } from 'react';
import { useThree } from '@react-three/fiber';
import { groundBasis } from '#graphics/three/ground/ground-frame.js';
import type { GroundUpAxis } from '#graphics/three/ground/ground-frame.js';
import { KeyLight } from '#graphics/three/ground/ground-self-shadow.js';
import { useRenderTier } from '#graphics/three/use-render-tier.js';
import { isViewportWebGpu } from '#graphics/three/viewport-cad-renderer.js';

/**
 * The canvas's world-fixed key light, which the lights shine and the ground shadow bakes the shadow of.
 *
 * @param isEnabled - Whether shadows are shown.
 * @param upDirection - The scene's up axis.
 * @returns The key light, or `undefined` where the canvas draws no shadows or its render tier leaves it out.
 * @public
 */
export const useKeyLight = (isEnabled: boolean, upDirection: GroundUpAxis): KeyLight | undefined => {
  const { gl } = useThree();
  const { selfShadow } = useRenderTier().features;
  const keyLight = useMemo(() => {
    if (!isEnabled || !isViewportWebGpu(gl) || selfShadow === 'off') {
      return undefined;
    }
    const light = new KeyLight(selfShadow);
    light.initialize(gl);
    return light;
  }, [gl, isEnabled, selfShadow]);
  useLayoutEffect(
    () => () => {
      keyLight?.dispose();
    },
    [keyLight],
  );
  useLayoutEffect(() => {
    keyLight?.aim(groundBasis(upDirection));
  }, [keyLight, upDirection]);
  return keyLight;
};
