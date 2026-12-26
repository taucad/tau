import React from 'react';
import type { ReactNode } from 'react';
import type * as THREE from 'three';
import { flushSync } from '@react-three/fiber';
import { createThreeRenderMatrix } from '@taucad/three/spatial';
import { Lights } from '#graphics/three/react/lights.jsx';
import { GroundShadow } from '#graphics/three/react/ground-shadow.jsx';
import { useKeyLight } from '#graphics/three/react/use-key-light.js';
import type { SectionCut } from '#graphics/section-cuts.js';
import { sectionReachOf } from '#graphics/three/materials/section-clip.js';
import { SectionClippingGroup } from '#graphics/three/react/section-clipping-group.jsx';
import { useLiveSectionCutSet, useSectionPieces, useSectionStripes } from '#graphics/three/use-section-view.js';
import { useGeometryBounds } from '#graphics/three/use-geometry-bounds.js';
import { defaultStageOptions } from '#graphics/three/stage-options.js';
import type { StageOptions } from '#graphics/three/stage-options.js';
import { useGraphics, useGraphicsSelector, useRenderFrame, useRenderFrameRetarget } from '#hooks/use-graphics.jsx';
import { createSectionViewSafeSnapshotStore } from '#graphics/three/utils/section-view-safe-snapshot.js';
import type { SectionViewSafeSnapshotStore } from '#graphics/three/utils/section-view-safe-snapshot.js';
import { useViewerEnvironment, useViewerFeature } from '#environment/viewer-environment.jsx';

const SectionContourFills = React.lazy(async () => {
  const module = await import('#graphics/three/react/section-contour-fill.jsx');
  return { default: module.SectionContourFills };
});

type StageProperties = {
  readonly children: ReactNode;
  readonly stageOptions?: StageOptions;
} & Omit<React.HTMLAttributes<HTMLDivElement>, 'id'>;

type SectionViewSceneProperties = {
  // oxlint-disable-next-line typescript/no-restricted-types -- valid React ref type
  readonly innerRef: React.RefObject<THREE.Group | null>;
  readonly snapshotRef: React.RefObject<SectionViewSafeSnapshotStore>;
  readonly children: ReactNode;
};

/**
 * Section clipping and caps around the stage's model. The section view is read here rather than in
 * `Stage`, so a cut step re-renders this subtree but not `Stage`, whose re-render would hand the
 * clipping group a new child element and make it re-traverse the model.
 *
 * The caps commit the live cut list, and the clip removes only the committed one. The caps report a commit from their
 * frame callback, which runs before the clip's; flushing it here re-renders the clip with the committed pieces within
 * that frame, so the clip and the caps never draw different cut lists.
 * @public
 */
export function SectionViewScene({ innerRef, snapshotRef, children }: SectionViewSceneProperties): React.JSX.Element {
  const graphicsActor = useGraphics();
  const isSectionViewActive = useGraphicsSelector((state) => state.context.isSectionViewActive);
  const liveCutSet = useLiveSectionCutSet();
  const committedPieces = useSectionPieces();
  const { stripeFrequency } = useSectionStripes();
  const { metersPerRenderUnit } = useRenderFrame();
  const radius = useGraphicsSelector((state) => state.context.geometryRadius);
  const center = useGraphicsSelector((state) => state.context.geometryCenter);
  const reach = sectionReachOf(radius, center) / metersPerRenderUnit;
  const commit = React.useCallback(
    (cuts: readonly SectionCut[]): void => {
      flushSync(() => {
        graphicsActor.send({ type: 'commitSectionCuts', payload: cuts });
      });
    },
    [graphicsActor],
  );

  return (
    <>
      <SectionClippingGroup innerRef={innerRef} pieces={committedPieces} reach={reach}>
        {children}
      </SectionClippingGroup>
      <React.Suspense fallback={null}>
        {isSectionViewActive ? (
          <SectionContourFills
            cutSet={liveCutSet}
            enabled={isSectionViewActive}
            innerRef={innerRef}
            snapshotRef={snapshotRef}
            stripeFrequency={stripeFrequency}
            reach={reach}
            onCommit={commit}
          />
        ) : null}
      </React.Suspense>
    </>
  );
}

/**
 * The scene root around the model: it measures the geometry, which anchors the render frame and frames the camera
 * through the graphics actor, follows the render frame, applies section clipping and caps, and adds the lights.
 *
 * @param props - The model as children, the stage options and the group's attributes.
 * @returns The stage group.
 * @public
 */
export function Stage({
  children,
  stageOptions = defaultStageOptions,
  ...properties
}: StageProperties): React.JSX.Element {
  const outer = React.useRef<THREE.Group>(null);
  // oxlint-disable-next-line typescript/no-restricted-types -- valid React ref type
  const innerRef = React.useRef<THREE.Group | null>(null);
  const [sectionSnapshot] = React.useState(createSectionViewSafeSnapshotStore);
  const sectionSnapshotRef = React.useRef(sectionSnapshot);

  const enableMatcap = useGraphicsSelector((state) => state.context.enableMatcap);
  const enableShadows = useGraphicsSelector((state) => state.context.enableShadows);
  const isLightsOn = useGraphicsSelector((state) => state.context.isLightsOn);
  const upDirection = useGraphicsSelector((state) => state.context.upDirection);

  // Gate the e2e test bridge behind the debug flag so it is never mounted or
  // executed in prod. The e2e suite runs with `TAU_DEBUG=true` (see
  // apps/ui-e2e/global-setup.ts), which resolves this flag on.
  const isTauDebugEnabled = useViewerFeature('tauDebug');
  const { debugStageBridge: DebugStageBridge } = useViewerEnvironment();

  const renderFrame = useRenderFrame();
  const retargetScene = React.useCallback((nextRenderFrame: typeof renderFrame): void => {
    if (!outer.current) {
      return;
    }
    outer.current.matrix.copy(createThreeRenderMatrix(nextRenderFrame));
    outer.current.matrixWorldNeedsUpdate = true;
    outer.current.updateWorldMatrix(true, true);
  }, []);
  useRenderFrameRetarget(retargetScene);

  const keyLight = useKeyLight(enableShadows, upDirection);
  const { geometryRadius } = useGeometryBounds(innerRef, outer, stageOptions);

  return (
    <group {...properties}>
      <React.Suspense fallback={null}>
        {isTauDebugEnabled && DebugStageBridge ? <DebugStageBridge isGeometryFramed={geometryRadius > 0} /> : undefined}
      </React.Suspense>
      <group ref={outer} matrixAutoUpdate={false}>
        <SectionViewScene innerRef={innerRef} snapshotRef={sectionSnapshotRef}>
          <group ref={innerRef}>{children}</group>
        </SectionViewScene>
      </group>
      <Lights
        settings={stageOptions.lighting}
        enableMatcap={enableMatcap}
        isLightsOn={isLightsOn}
        sceneRadius={geometryRadius > 0 ? geometryRadius / renderFrame.metersPerRenderUnit : 0}
        upDirection={upDirection}
        keyLight={keyLight}
      />
      <GroundShadow modelRef={innerRef} isEnabled={enableShadows} keyLight={keyLight} />
    </group>
  );
}
