import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import type { RefObject } from 'react';
import { PerspectiveCamera, Vector3 } from 'three';
import type { Camera, Group, Object3D } from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import { toThreeRenderPoint } from '@taucad/three/spatial';
import { useViewerEnvironment } from '#environment/viewer-environment.jsx';
import { useGraphics, useGraphicsSelector, useModelInteractionSelector, useRenderFrame } from '#hooks/use-graphics.jsx';
import { selectPresentedGeometryKey, selectRestedPoseRevision } from '#machines/graphics.machine.js';
import { SceneOverlay } from '#graphics/three/scene-overlay.jsx';
import { useRenderTier } from '#graphics/three/use-render-tier.js';
import { isViewportWebGpu } from '#graphics/three/viewport-cad-renderer.js';
import { groundBasis, groundElevationFade, resolveGroundFrame } from '#graphics/three/ground/ground-frame.js';
import type { GroundBasis, GroundFrame } from '#graphics/three/ground/ground-frame.js';
import {
  collectFieldGroundCasters,
  collectGroundCasters,
  groundCasterBounds,
  joinGroundCasters,
  mergeGroundCasters,
  simplifyGroundCaster,
} from '#graphics/three/ground/ground-caster.js';
import type { GroundCaster } from '#graphics/three/ground/ground-caster.js';
import { FieldGroundCasters } from '#graphics/three/ground/field-ground-casters.js';
import { GroundShadowBaker } from '#graphics/three/ground/ground-shadow-bake.js';
import { createGroundComposite } from '#graphics/three/ground/ground-shadow-composite.js';
import { GroundOcclusionLight, registerGroundOcclusion } from '#graphics/three/ground/ground-occlusion.js';
import {
  GroundSelfShadowBaker,
  GroundSelfShadowLight,
  registerGroundSelfShadow,
} from '#graphics/three/ground/ground-self-shadow.js';
import { createGroundLightPool, findPoolLights, readPoolLights } from '#graphics/three/ground/ground-light-pool.js';
import type { GroundPoolLight, PoolLightSource } from '#graphics/three/ground/ground-light-pool.js';
import { viewerRenderProfile } from '@taucad/types/constants/viewer-render-profile';

/** After the frame's bounds measurement (priority 0), before the post owner draws the scene (priority 1). */
const bakePriority = 0.5;
/** After the post owner and the emphasis overlay, before the grid and axes (priority 2). */
const compositePriority = 1.75;

/** The rested pose graphics holds now, read outside React's last render. */
const selectCurrentRestedPose = (graphics: ReturnType<typeof useGraphics>): number | undefined =>
  selectRestedPoseRevision(graphics.getSnapshot());

/**
 * Triangles above which the self-shadow bakes the floor's simplified caster rather than the model's own surfaces: its
 * sixteen draws of the full surfaces stay a one-off cost well under a frame up to here.
 */
const selfShadowTriangleBudget = 2_000_000;

type PendingBake = {
  caster: GroundCaster;
  /** The surfaces the self-shadow bakes: the model's own, unsimplified, within its budget. */
  surfaces: GroundCaster;
  frame: GroundFrame;
  basis: GroundBasis;
};

const scratchDirection = new Vector3();
const scratchCenter = new Vector3();

/** The sine of the camera's elevation above the floor plane at the shadow's centre. */
const cameraElevationSine = (camera: Camera, basis: GroundBasis, center: Vector3): number => {
  const up = scratchCenter.set(...basis.up);
  if (camera instanceof PerspectiveCamera) {
    const toCamera = scratchDirection.setFromMatrixPosition(camera.matrixWorld).sub(center);
    const length = toCamera.length();
    return length > 0 ? toCamera.dot(up) / length : 1;
  }
  // An orthographic camera looks along its own axis wherever it stands.
  return -camera.getWorldDirection(scratchDirection).dot(up);
};

/**
 * The soft ground shadow under the model: baked once per presented geometry, settled pose, render frame, up axis,
 * render tier or settled field shape, never while orbiting; drawn each frame as one floor quad in its own overlay pass, after the post owner and
 * before the grid. It also places the part's ground occlusion. Tau Brain `research/viewer-ground-shadow-blueprint.md`.
 *
 * @param props - The model's group and whether the shadow is shown.
 * @returns The overlay that draws the floor.
 * @public
 */
export function GroundShadow({
  modelRef,
  isEnabled,
}: {
  // oxlint-disable-next-line typescript/no-restricted-types -- React refs use null
  readonly modelRef: RefObject<Group | null>;
  readonly isEnabled: boolean;
}): React.JSX.Element | undefined {
  const { gl, scene, invalidate } = useThree();
  const webGpu = isViewportWebGpu(gl);
  const { features } = useRenderTier();
  const tier = features.groundShadow;
  const selfShadowTier = features.selfShadow;
  const isSectionViewActive = useGraphicsSelector((state) => state.context.isSectionViewActive);
  const { colorScheme } = useViewerEnvironment();
  const upDirection = useGraphicsSelector((state) => state.context.upDirection);
  const isLightsOn = useGraphicsSelector((state) => state.context.isLightsOn);
  const geometryKey = useGraphicsSelector(selectPresentedGeometryKey);
  const presentedRevision = useGraphicsSelector((state) => state.context.gltfPresentation.presentedRevision);
  const graphics = useGraphics();
  const restedPose = useGraphicsSelector(selectRestedPoseRevision);
  // Hiding, isolating or fading a component changes what casts.
  const displayRevision = useModelInteractionSelector((state) => state.context.displayRevision);
  const renderFrame = useRenderFrame();
  const { metersPerRenderUnit } = renderFrame;

  const baker = useMemo(() => (webGpu ? new GroundShadowBaker() : undefined), [webGpu]);
  const composite = useMemo(() => createGroundComposite(scene), [scene]);
  const occlusion = useMemo(() => new GroundOcclusionLight(), []);
  const pool = useMemo(() => createGroundLightPool(), []);
  const selfShadow = useMemo(
    () =>
      webGpu && selfShadowTier !== 'off'
        ? new GroundSelfShadowLight(new GroundSelfShadowBaker(selfShadowTier))
        : undefined,
    [webGpu, selfShadowTier],
  );
  useLayoutEffect(
    () => () => {
      selfShadow?.baker.dispose();
    },
    [selfShadow],
  );
  useLayoutEffect(
    () => () => {
      baker?.dispose();
    },
    [baker],
  );
  useLayoutEffect(
    () => () => {
      composite.dispose();
    },
    [composite],
  );
  useLayoutEffect(
    () => () => {
      pool.dispose();
    },
    [pool],
  );

  // The occlusion light joins the scene after the lights it dims, so its node runs after theirs.
  useLayoutEffect(() => {
    if (!webGpu) {
      return undefined;
    }
    registerGroundOcclusion(gl);
    scene.add(occlusion);
    if (selfShadow) {
      registerGroundSelfShadow(gl);
      scene.add(selfShadow);
    }
    return () => {
      scene.remove(occlusion);
      if (selfShadow) {
        scene.remove(selfShadow);
      }
    };
  }, [gl, occlusion, scene, selfShadow, webGpu]);

  useLayoutEffect(() => {
    composite.setScheme(colorScheme);
    pool.setScheme(colorScheme);
    invalidate();
  }, [colorScheme, composite, invalidate, pool]);

  useEffect(() => {
    invalidate();
  }, [isLightsOn, invalidate]);

  const state = useRef({
    dirty: true,
    pending: undefined as PendingBake | undefined,
    baked: false,
    /** The rested pose revision the last bake was prepared for. */
    poseRevision: undefined as number | undefined,
    // The meshes' merged caster, collected when the model changes; the fields trace theirs when their shape changes.
    meshes: undefined as GroundCaster | undefined,
    fields: new FieldGroundCasters(),
    /** The model's emitter lights, found when the model or its display changes rather than every frame. */
    poolLights: undefined as { root: Object3D; sources: PoolLightSource[] } | undefined,
    poolPlacements: [] as GroundPoolLight[],
  });
  const basis = groundBasis(upDirection);
  const originLevel = useMemo(() => {
    const origin = toThreeRenderPoint({ renderFrame, pointMeters: [0, 0, 0] });
    return origin.x * basis.up[0] + origin.y * basis.up[1] + origin.z * basis.up[2];
  }, [basis, renderFrame]);

  useEffect(() => {
    state.current.dirty = true;
    // A caster prepared for the old state would bake one stale frame.
    state.current.pending = undefined;
    state.current.meshes = undefined;
    state.current.fields.reset([]);
    state.current.poolLights = undefined;
    invalidate();
  }, [
    geometryKey,
    presentedRevision,
    displayRevision,
    originLevel,
    metersPerRenderUnit,
    upDirection,
    tier,
    selfShadow,
    isEnabled,
    invalidate,
  ]);

  // A pose episode drops the caster prepared for the old pose; the pose it rests at is baked again.
  useEffect(() => {
    // Graphics' pose, not this commit's: a frame may already have prepared a caster for a newer rest.
    const latestPose = selectCurrentRestedPose(graphics);
    if (latestPose === state.current.poseRevision) {
      return;
    }
    state.current.pending = undefined;
    if (latestPose !== undefined) {
      state.current.dirty = true;
      invalidate();
    }
  }, [restedPose, graphics, invalidate]);

  useEffect(() => {
    occlusion.strength.value = isEnabled && state.current.baked ? viewerRenderProfile.ground.occlusion.strength : 0;
    invalidate();
  }, [isEnabled, invalidate, occlusion]);

  const bake = (pending: PendingBake): void => {
    if (!baker || !isViewportWebGpu(gl)) {
      return;
    }
    const textures = baker.bake(gl, pending);
    selfShadow?.baker.bake(gl, { caster: pending.surfaces, frame: pending.frame, basis: pending.basis });
    composite.update(pending.frame, pending.basis, textures);
    pool.update(pending.frame, pending.basis);
    occlusion.up_.value.set(...pending.basis.up);
    occlusion.floor.value = pending.frame.floor;
    occlusion.falloff.value = viewerRenderProfile.ground.occlusion.falloff * pending.frame.diagonal;
    occlusion.strength.value = isEnabled ? viewerRenderProfile.ground.occlusion.strength : 0;
    state.current.baked = true;
  };

  /**
   * The self-shadow is baked for the settled pose and the whole part: while a drag or a clip moves the pose, or a section
   * exposes the inside, the bake no longer matches what is drawn, so the model shows no self-shadow at all. While it
   * shows, it measures the sky an upward face sees, so the ground occlusion leaves upward faces alone.
   */
  const applySelfShadow = (): void => {
    const isActive =
      selfShadow !== undefined &&
      isEnabled &&
      state.current.baked &&
      restedPose !== undefined &&
      !isSectionViewActive;
    selfShadow?.setActive(isActive, colorScheme);
    occlusion.upward.value = isActive ? 0 : viewerRenderProfile.ground.occlusion.upward;
  };

  const dropBake = (): void => {
    state.current.baked = false;
    occlusion.strength.value = 0;
  };

  /** Resolve the frame of a caster and queue its bake for the next frame. */
  const prepare = (merged: GroundCaster): void => {
    const frame =
      merged.triangles > 0
        ? resolveGroundFrame({ bounds: groundCasterBounds(merged), basis, originLevel, tier })
        : undefined;
    if (!frame) {
      dropBake();
      return;
    }
    const lockBand = 4 * viewerRenderProfile.ground.cutBelowFloor * frame.diagonal;
    // The next frame bakes it, so a dense part's clustering and its bake land in separate frames.
    const caster = simplifyGroundCaster(merged, { up: basis.up, floor: frame.floor, lockBand });
    state.current.pending = {
      caster,
      surfaces: merged.triangles <= selfShadowTriangleBudget ? merged : caster,
      frame,
      basis,
    };
    invalidate();
  };

  /**
   * Trace the fields whose shape held since the last frame, and queue a bake once every field's latest trace landed.
   */
  const poolLightSources = (model: Object3D): PoolLightSource[] => {
    const { current } = state;
    // A render frame change attaches new lights and detaches the kept ones.
    if (current.poolLights?.root !== model || current.poolLights.sources.some((light) => !light.parent)) {
      current.poolLights = { root: model, sources: findPoolLights(model) };
    }
    return current.poolLights.sources;
  };

  const castFields = (): void => {
    const { current } = state;
    // A field traces its solid only once its shape holds for a frame, never for a camera move; while a slider drags it,
    // the last bake stays until the trace of where the drag stopped lands.
    if (!isEnabled || current.fields.size === 0) {
      return;
    }
    const isChanging = current.fields.update(
      async (source) => source.trace(gl, basis),
      () => {
        invalidate();
      },
    );
    if (isChanging) {
      invalidate();
    }
    if (restedPose !== undefined && current.meshes && current.fields.takeChange()) {
      const meshes = current.meshes.triangles > 0 ? [current.meshes] : [];
      const casters = [...meshes, ...current.fields.casters()];
      if (casters.length > 0) {
        prepare(joinGroundCasters(casters));
      } else {
        dropBake();
      }
    }
  };

  useFrame(({ camera }) => {
    const { current } = state;
    const latestPose = selectCurrentRestedPose(graphics);
    if (current.pending) {
      bake(current.pending);
      current.pending = undefined;
    }
    if (current.dirty && isEnabled && latestPose !== undefined) {
      const model = modelRef.current;
      const meshes = mergeGroundCasters(model ? collectGroundCasters(model) : []);
      const fields = model ? collectFieldGroundCasters(model) : [];
      if (meshes.triangles > 0 || fields.length > 0) {
        current.dirty = false;
        current.poseRevision = latestPose;
        current.meshes = meshes;
        current.fields.reset(fields);
        if (fields.length === 0) {
          prepare(meshes);
        }
      } else {
        // Nothing casts yet, or every component is hidden: drop the last bake rather than show it again. The attempt
        // stays open, because a model still mounting has no meshes until a later frame.
        dropBake();
      }
    }
    castFields();
    const fade =
      isEnabled && current.baked ? groundElevationFade(cameraElevationSine(camera, basis, composite.center())) : 0;
    composite.setFade(fade);
    // Under "lights on", the model's own sources light the floor; the lights move with the model's pose.
    const model = modelRef.current;
    pool.setLights(
      isLightsOn && fade > 0 && model ? readPoolLights(poolLightSources(model), current.poolPlacements) : [],
    );
    pool.setFade(isLightsOn ? fade : 0);
    applySelfShadow();
  }, bakePriority);

  if (!webGpu) {
    return undefined;
  }
  return (
    <SceneOverlay overlayActive={isEnabled} renderPriority={compositePriority}>
      <primitive object={composite.mesh} />
      <primitive object={pool.mesh} />
    </SceneOverlay>
  );
}
