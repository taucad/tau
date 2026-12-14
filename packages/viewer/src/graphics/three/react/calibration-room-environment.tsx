import { memo, useLayoutEffect, useMemo } from 'react';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { OwnedLightingEnvironment } from '#graphics/three/react/lights.jsx';
import { useRenderTier } from '#graphics/three/use-render-tier.js';

/**
 * Three.js's neutral `RoomEnvironment`, for the Onshape calibration page only: Onshape lights its viewer with a neutral
 * room, so the calibration compares against one. The viewer and its captures light with the softbox studio
 * (`viewerRenderProfile.lighting.softbox`); the room is neither a profile value nor a viewer setting.
 *
 * Mount it inside the canvas with the stage's lighting environment set to `'none'`, so it is the only environment on
 * the scene. It captures and prefilters the room at the render tier's resolution, and restores the previous
 * environment when it unmounts.
 *
 * @returns The room's capture portal.
 * @public
 */
export const CalibrationRoomEnvironment = memo(function CalibrationRoomEnvironment(): React.JSX.Element {
  const resolution = useRenderTier().features.environmentResolution;
  const room = useMemo(() => new RoomEnvironment(), []);
  useLayoutEffect(
    () => () => {
      room.dispose();
    },
    [room],
  );
  // The capture repeats whenever its children change: one element per room.
  const children = useMemo(() => <primitive object={room} />, [room]);
  return (
    <OwnedLightingEnvironment resolution={resolution} near={0.01} far={100}>
      {children}
    </OwnedLightingEnvironment>
  );
});
