import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import type { RefObject } from 'react';
import { Vector3 } from 'three';
import type { Group, Object3D } from 'three';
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
  blocksLight,
  collectFieldGroundCasters,
  collectGroundCasters,
  groundCasterBounds,
  joinGroundCasters,
  mergeGroundCasters,
  nameGroundCasters,
  simplifyGroundCaster,
} from '#graphics/three/ground/ground-caster.js';
import type { GroundCaster, SurfaceCaster } from '#graphics/three/ground/ground-caster.js';
import { FieldGroundCasters } from '#graphics/three/ground/field-ground-casters.js';
import { cameraElevationSine, GroundShadowBaker } from '#graphics/three/ground/ground-shadow-bake.js';
import { createGroundComposite } from '#graphics/three/ground/ground-shadow-composite.js';
import { GroundOcclusionLight, registerGroundOcclusion } from '#graphics/three/ground/ground-occlusion.js';
import type { KeyLight, KeyLightSurfaces } from '#graphics/three/ground/ground-self-shadow.js';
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
 * Triangles above which the key shines unshadowed: its shadow draws the model's own surfaces once per light sample, and
 * a simplified copy would shade them falsely wherever it differs.
 */
const selfShadowTriangleBudget = 2_000_000;

/** Light samples a field marches per frame: at a million rays each, all of them at once would hold up a frame. */
const fieldTilesPerFrame = 1;

type PendingBake = {
  caster: GroundCaster;
  /** The surfaces the key light's shadow bakes: the drawn ones that stop light, or none past its budget. */
  surfaces: KeyLightSurfaces | undefined;
  frame: GroundFrame;
  basis: GroundBasis;
  from: BakeSource | undefined;
};

/** Everything a bake without fields is made from. */
type BakeSource = Readonly<{
  /** The casters' name, by `nameGroundCasters`. */
  casters: string;
  renderer: unknown;
  baker: GroundShadowBaker;
  keyLight: KeyLight | undefined;
  basis: GroundBasis;
  originLevel: number;
  tier: Parameters<typeof resolveGroundFrame>[0]['tier'];
}>;

const isSameBake = (left: BakeSource, right: BakeSource): boolean =>
  left.casters === right.casters &&
  left.renderer === right.renderer &&
  left.baker === right.baker &&
  left.keyLight === right.keyLight &&
  left.basis === right.basis &&
  Math.fround(left.originLevel) === Math.fround(right.originLevel) &&
  left.tier === right.tier;

const scratchUp = new Vector3();

/**
 * The soft ground shadow under the model: baked once per presented geometry, settled pose, render frame, up axis,
 * render tier or settled field shape, never while orbiting; drawn each frame as one floor quad in its own overlay pass, after the post owner and
 * before the grid. It also places the part's ground occlusion. Tau Brain `research/viewer-ground-shadow-blueprint.md`.
 *
 * The key light's shadow on the model itself is baked here too, from the same casters at the same moments.
 *
 * @param props - The model's group, whether the shadow is shown and the key light, where the canvas has one.
 * @returns The overlay that draws the floor.
 * @public
 */
export function GroundShadow({
  modelRef,
  isEnabled,
  keyLight,
}: {
  // oxlint-disable-next-line typescript/no-restricted-types -- React refs use null
  readonly modelRef: RefObject<Group | null>;
  readonly isEnabled: boolean;
  readonly keyLight: KeyLight | undefined;
}): React.JSX.Element | undefined {
  const { gl, scene, invalidate } = useThree();
  const webGpu = isViewportWebGpu(gl);
  const { features } = useRenderTier();
  const tier = features.groundShadow;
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

  useLayoutEffect(() => {
    if (!webGpu) {
      return undefined;
    }
    registerGroundOcclusion(gl);
    scene.add(occlusion);
    return () => {
      scene.remove(occlusion);
    };
  }, [gl, occlusion, scene, webGpu]);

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
    /** What the last bake was made from, while it still shows: a model that casts the same is not baked again. */
    bakedFrom: undefined as BakeSource | undefined,
    /** The rested pose revision the last bake was prepared for. */
    poseRevision: undefined as number | undefined,
    // The meshes' merged caster, collected when the model changes; the fields trace theirs when their shape changes.
    meshes: undefined as SurfaceCaster | undefined,
    /** The meshes among them that stop light, merged. */
    opaque: undefined as SurfaceCaster | undefined,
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
    keyLight,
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
    if (pending.surfaces) {
      keyLight?.beginBake({ surfaces: pending.surfaces, frame: pending.frame, basis: pending.basis });
    } else {
      keyLight?.dropBake();
    }
    composite.update(pending.frame, pending.basis, textures);
    pool.update(pending.frame, pending.basis);
    occlusion.up_.value.set(...pending.basis.up);
    occlusion.floor.value = pending.frame.floor;
    occlusion.falloff.value = viewerRenderProfile.ground.occlusion.falloff * pending.frame.diagonal;
    occlusion.strength.value = isEnabled ? viewerRenderProfile.ground.occlusion.strength : 0;
    state.current.baked = true;
    state.current.bakedFrom = pending.from;
  };

  const dropBake = (): void => {
    state.current.baked = false;
    state.current.bakedFrom = undefined;
    occlusion.strength.value = 0;
  };

  /** Resolve the frame of a caster and queue its bake for the next frame. */
  const prepare = (merged: GroundCaster, opaque: SurfaceCaster, from?: BakeSource): void => {
    const frame =
      merged.triangles > 0
        ? resolveGroundFrame({
            bounds: groundCasterBounds(merged),
            basis,
            originLevel,
            tier,
            hasKey: keyLight !== undefined,
          })
        : undefined;
    if (!frame) {
      dropBake();
      return;
    }
    const lockBand = 4 * viewerRenderProfile.ground.cutBelowFloor * frame.diagonal;
    // The next frame bakes it, so a dense part's clustering and its bake land in separate frames.
    state.current.pending = {
      caster: simplifyGroundCaster(merged, { up: basis.up, floor: frame.floor, lockBand }),
      surfaces:
        opaque.triangles <= selfShadowTriangleBudget
          ? { meshes: opaque, fields: state.current.fields.sources() }
          : undefined,
      frame,
      basis,
      from,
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
      const { meshes } = current;
      const casters = current.fields.casters();
      if (meshes.triangles > 0 || casters.length > 0) {
        prepare(joinGroundCasters(meshes.triangles > 0 ? [meshes, ...casters] : casters), current.opaque ?? meshes);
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
      const casters = model ? collectGroundCasters(model) : [];
      const fields = model ? collectFieldGroundCasters(model) : [];
      const from: BakeSource | undefined =
        baker && fields.length === 0
          ? { casters: nameGroundCasters(casters), renderer: gl, baker, keyLight, basis, originLevel, tier }
          : undefined;
      // A new finish, name or value draws the same solid in the same place: its shadow is already there.
      if (from && current.bakedFrom && isSameBake(from, current.bakedFrom)) {
        current.dirty = false;
        current.poseRevision = latestPose;
      } else {
        const meshes = mergeGroundCasters(casters);
        const solid = casters.filter((mesh) => blocksLight(mesh));
        if (meshes.triangles > 0 || fields.length > 0) {
          current.dirty = false;
          current.poseRevision = latestPose;
          current.meshes = meshes;
          current.opaque = solid.length === casters.length ? meshes : mergeGroundCasters(solid);
          current.fields.reset(fields);
          if (fields.length === 0) {
            prepare(meshes, current.opaque, from);
          } else {
            // The fields' traces take frames to land; until then the last bake may be another shape's.
            keyLight?.dropBake();
            current.bakedFrom = undefined;
          }
        } else {
          // Nothing casts yet, or every component is hidden: drop the last bake rather than show it again. The attempt
          // stays open, because a model still mounting has no meshes until a later frame.
          dropBake();
        }
      }
    }
    castFields();
    const fade =
      isEnabled && current.baked
        ? groundElevationFade(cameraElevationSine(camera, scratchUp.set(...basis.up), composite.center()))
        : 0;
    composite.setFade(fade);
    // Under "lights on", the model's own sources light the floor; the lights move with the model's pose.
    const model = modelRef.current;
    pool.setLights(
      isLightsOn && fade > 0 && model ? readPoolLights(poolLightSources(model), current.poolPlacements) : [],
    );
    pool.setFade(isLightsOn ? fade : 0);
    if (keyLight) {
      const tiles = current.fields.size > 0 ? fieldTilesPerFrame : Number.POSITIVE_INFINITY;
      if (isViewportWebGpu(gl) && keyLight.continueBake(gl, tiles)) {
        invalidate();
      }
      // The bake holds the whole part at its settled pose: while a drag or a clip moves the pose, or a section exposes
      // the inside, it no longer matches what is drawn, and the key shines unshadowed.
      keyLight.showShadow(current.baked && restedPose !== undefined && !isSectionViewActive);
    }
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
