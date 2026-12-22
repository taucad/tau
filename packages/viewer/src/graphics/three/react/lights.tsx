import { useDeferredValue, useLayoutEffect, useMemo, useRef } from 'react';
import type * as THREE from 'three';
import {
  BackSide,
  CubeTexture,
  CubeCamera,
  Scene,
  CubeUVReflectionMapping,
  DataTexture,
  EquirectangularReflectionMapping,
  HalfFloatType,
  LinearFilter,
  LinearSRGBColorSpace,
  PMREMGenerator,
  RenderTarget,
  RGBAFormat,
} from 'three';
import { CubeRenderTarget, PMREMGenerator as WebGpuPmremGenerator } from 'three/webgpu';
import { createPortal, useThree, useFrame } from '@react-three/fiber';
import { Environment } from '@react-three/drei';
import { viewerRenderProfile } from '@taucad/types/constants/viewer-render-profile';
import {
  applyLightingForCamera,
  ambientBaseIntensity,
  headlampBaseIntensity,
  defaultHeadlampConfig,
  darkModeIntensityScale,
  darkModeAmbientBoost,
  defaultStudioLighting,
  bakeStudioEnvironmentEquirect,
} from '#graphics/three/utils/lights.utils.js';
import type { StudioLightingSettings } from '#graphics/three/utils/lights.utils.js';
import { isViewportWebGpu } from '#graphics/three/viewport-cad-renderer.js';
import { useRenderTier } from '#graphics/three/use-render-tier.js';
import type { KeyLight } from '#graphics/three/ground/ground-self-shadow.js';
import { useViewerEnvironment } from '#environment/viewer-environment.jsx';

/** The studio intensities the "lights on" presentation replaces; its floor pool belongs to the ground. */
const { headlampIntensity, environmentIntensity, ambientIntensity } = viewerRenderProfile.presentations.lightsOn;
const lightsOnIntensities = { headlampIntensity, environmentIntensity, ambientIntensity } as const;

type UpDirection = 'x' | 'y' | 'z';

type LightsProperties = {
  readonly settings?: Partial<StudioLightingSettings>;
  readonly enableMatcap?: boolean;
  /** The "lights on" presentation: `viewerRenderProfile.presentations.lightsOn` replaces the studio intensities. */
  readonly isLightsOn?: boolean;
  readonly sceneRadius?: number;
  readonly upDirection?: UpDirection;
  /** The world-fixed key light, which carries part of the studio's light while it shines. */
  readonly keyLight?: KeyLight;
};

/** Camera-relative PBR lighting with owned environment reflections, and the world-fixed key light when there is one. */
export function Lights({
  settings,
  enableMatcap = false,
  isLightsOn = false,
  sceneRadius = 0,
  upDirection = 'z',
  keyLight,
}: LightsProperties): React.JSX.Element {
  const { camera, scene, gl, invalidate } = useThree();
  const lighting = {
    ...defaultStudioLighting,
    ...settings,
    ...(isLightsOn ? lightsOnIntensities : {}),
  };
  const cameraLightReference = useRef<THREE.DirectionalLight>(null);
  const ambientReference = useRef<THREE.AmbientLight>(null);
  const { colorScheme } = useViewerEnvironment();
  const isDark = colorScheme === 'dark';

  // Lighting operates in normalized render units; use a neutral radius only before geometry loads.
  const clampedSceneRadius = sceneRadius > 0 ? sceneRadius : 1;

  useLayoutEffect(() => {
    // oxlint-disable-next-line react/immutability -- This effect owns the external Three renderer's exposure setting.
    gl.toneMappingExposure = lighting.exposure;
    invalidate();
  }, [gl, invalidate, lighting.exposure]);

  // Dark mode raises the ambient floor while preserving the key and reflections.
  const themeIntensityScale = isDark ? darkModeIntensityScale : 1;
  const themeAmbientBoost = isDark ? darkModeAmbientBoost : 1;

  // One configuration per input change, so a lighting frame allocates nothing.
  const { headlampIntensity, ambientIntensity, environmentIntensity } = lighting;
  const config = useMemo(
    () => ({
      sceneRadius: clampedSceneRadius,
      upDirection,
      headlampIntensity,
      ambientIntensity,
      environmentIntensity,
      headlampConfig: defaultHeadlampConfig,
      themeIntensityScale,
      themeAmbientBoost,
      webGpuPmrem: isViewportWebGpu(gl),
    }),
    [
      clampedSceneRadius,
      upDirection,
      headlampIntensity,
      ambientIntensity,
      environmentIntensity,
      themeIntensityScale,
      themeAmbientBoost,
      gl,
    ],
  );

  // Per-frame updates delegated to the shared camera-relative lighting utility.
  useFrame(() => {
    const level = (environmentIntensity * themeIntensityScale) / defaultStudioLighting.environmentIntensity;
    applyLightingForCamera({
      scene,
      camera,
      headlamp: cameraLightReference.current ?? undefined,
      ambient: ambientReference.current ?? undefined,
      config,
      studio: keyLight?.apply(camera, level),
    });
  });

  const showEnvironment = useDeferredValue(!enableMatcap);
  // The canvas's render tier sizes the environment (`viewerRenderProfile.lighting.environmentResolution`).
  const resolution = useRenderTier().features.environmentResolution;

  // Drei recaptures whenever its children change, so each environment is memoised on exactly what it draws: only
  // the environment's own geometry and radiance recapture.
  const softboxEnvironment = useMemo(() => <SoftboxLightingEnvironment resolution={resolution} />, [resolution]);
  const whiteEnvironment = useMemo(
    () => (
      <OwnedLightingEnvironment resolution={resolution} near={0.01} far={20}>
        <mesh>
          <sphereGeometry args={[10, 32, 16]} />
          <meshBasicMaterial color='white' side={BackSide} toneMapped={false} />
        </mesh>
      </OwnedLightingEnvironment>
    ),
    [resolution],
  );

  return (
    <>
      {/* Low diffuse fill; conductors receive illumination from the environment. */}
      <ambientLight ref={ambientReference} intensity={ambientBaseIntensity} />

      {/* Key direction stays upper-right in view space. */}
      <directionalLight ref={cameraLightReference} intensity={headlampBaseIntensity} color='white' />

      {keyLight ? <primitive object={keyLight.light} /> : null}

      {showEnvironment && lighting.environment === 'softbox' ? softboxEnvironment : null}
      {showEnvironment && lighting.environment === 'white' ? whiteEnvironment : null}
    </>
  );
}

/**
 * The profile's analytic softbox studio (`viewerRenderProfile.lighting.softbox`), baked once per resolution into an
 * equirectangular texture and prefiltered from it directly. There is no capture scene, so reflections show only the
 * graded surround and the feathered cards. A width of four times the resolution gives the filtered cube faces the
 * render tier's size (`PMREMGenerator` sizes faces from a quarter of the equirectangular width).
 *
 * @param props - The cube face size the render tier asks for.
 * @returns Nothing; the environment is installed on the scene.
 */
function SoftboxLightingEnvironment({ resolution }: { readonly resolution: number }): React.ReactNode {
  const { scene, gl, invalidate } = useThree();
  useLayoutEffect(() => {
    const width = 4 * resolution;
    const height = 2 * resolution;
    const source = new DataTexture(
      bakeStudioEnvironmentEquirect(viewerRenderProfile.lighting.softbox, width, height),
      width,
      height,
      RGBAFormat,
      HalfFloatType,
    );
    source.mapping = EquirectangularReflectionMapping;
    source.magFilter = LinearFilter;
    source.minFilter = LinearFilter;
    source.colorSpace = LinearSRGBColorSpace;
    source.needsUpdate = true;
    const generator = isViewportWebGpu(gl) ? new WebGpuPmremGenerator(gl) : new PMREMGenerator(gl);
    let filtered: ReturnType<typeof generator.fromEquirectangular>;
    const nodeTarget = generator instanceof WebGpuPmremGenerator ? createNodePmremTarget(resolution) : undefined;
    try {
      filtered =
        generator instanceof WebGpuPmremGenerator
          ? generator.fromEquirectangular(source, nodeTarget)
          : generator.fromEquirectangular(source);
    } catch (error) {
      nodeTarget?.dispose();
      throw error;
    } finally {
      generator.dispose();
      source.dispose();
    }
    const previous = scene.environment;
    // oxlint-disable-next-line react/immutability -- This effect owns the external Three scene's filtered environment and restores it on cleanup.
    scene.environment = filtered.texture;
    invalidate();
    return () => {
      if (scene.environment === filtered.texture) {
        scene.environment = previous;
      }
      filtered.dispose();
    };
  }, [gl, invalidate, scene, resolution]);
  return undefined;
}

/** Three's CubeUV atlas is at least `3 × 16 × 7` texels wide, whatever the face size (`PMREMGenerator._allocateTarget`). */
const pmremMinimumAtlasFaceWidth = 16 * 7;

/**
 * Three r184's node PMREM defaults to a depth attachment although filtering only draws fullscreen quads. Supply its
 * public output target with the same CubeUV layout and format. The width must match three's own atlas: its sampler
 * places faces by that layout, so a narrower target (faces under 112 texels, the software tier's 64) scrambles every
 * reflection across cube-face seams.
 *
 * @param resolution - The cube face size the render tier asks for.
 * @returns A CubeUV output target for `PMREMGenerator`.
 */
function createNodePmremTarget(resolution: number): RenderTarget {
  const faceSize = 2 ** Math.floor(Math.log2(resolution));
  const target = new RenderTarget(3 * Math.max(faceSize, pmremMinimumAtlasFaceWidth), 4 * faceSize, {
    magFilter: LinearFilter,
    minFilter: LinearFilter,
    generateMipmaps: false,
    type: HalfFloatType,
    format: RGBAFormat,
    colorSpace: LinearSRGBColorSpace,
    depthBuffer: false,
    stencilBuffer: false,
  });
  target.texture.mapping = CubeUVReflectionMapping;
  target.texture.name = 'PMREM.cubeUv';
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Match Three's PMREM discriminator.
  Object.assign(target.texture, { isPMREMTexture: true });
  target.scissorTest = true;
  return target;
}

/** Capture node environments with the target recognized by both node backends. */
function NodeLightingEnvironment({
  children,
  resolution,
  near,
  far,
}: {
  readonly children: React.ReactNode;
  readonly resolution: number;
  readonly near: number;
  readonly far: number;
}): React.JSX.Element {
  const { scene, gl, invalidate } = useThree();
  const captureScene = useMemo(() => new Scene(), []);
  const target = useMemo(() => new CubeRenderTarget(resolution, { type: HalfFloatType }), [resolution]);
  const camera = useMemo(() => new CubeCamera(near, far, target), [near, far, target]);
  useLayoutEffect(
    () => () => {
      target.dispose();
    },
    [target],
  );
  useLayoutEffect(() => {
    if (!isViewportWebGpu(gl)) {
      return undefined;
    }
    const previous = scene.environment;
    const previousMrt = gl.getMRT();
    const previousTarget = gl.getRenderTarget();
    const previousFace = gl.getActiveCubeFace();
    const previousMip = gl.getActiveMipmapLevel();
    const previousXr = gl.xr.enabled;
    try {
      gl.setMRT(null);
      camera.update(gl, captureScene);
    } finally {
      gl.setMRT(previousMrt);
      gl.setRenderTarget(previousTarget, previousFace, previousMip);
      gl.xr.enabled = previousXr;
    }
    // oxlint-disable-next-line react/immutability -- Own this captured scene environment until replacement.
    scene.environment = target.texture;
    invalidate();
    return () => {
      scene.environment = previous;
    };
  }, [camera, captureScene, children, gl, invalidate, scene, target]);
  return <>{createPortal(children, captureScene)}</>;
}

/**
 * Capture an environment scene, prefilter it into a target this mount owns, and install it on the scene; the
 * appropriate source capture for each renderer family. Children are captured again whenever they change, so pass a
 * memoised element.
 *
 * @param props - The environment scene, the cube face size and the capture camera's clip range.
 * @returns The capture portal.
 */
export function OwnedLightingEnvironment({
  children,
  resolution,
  near,
  far,
}: {
  readonly children: React.ReactNode;
  readonly resolution: number;
  readonly near: number;
  readonly far: number;
}): React.JSX.Element {
  const { scene, gl, invalidate } = useThree();
  useLayoutEffect(() => {
    // The child Environment's layout effect has captured and installed its cubemap.
    // Supplying the finished PMREM bypasses Three's implicit, unowned texture cache.
    const source = scene.environment;
    if (!(source instanceof CubeTexture)) {
      return undefined;
    }
    // A generator keeps a ping-pong target as large as its output until disposed, and is only
    // needed while filtering: each capture gets its own and releases it immediately.
    const generator = isViewportWebGpu(gl) ? new WebGpuPmremGenerator(gl) : new PMREMGenerator(gl);
    const nodeTarget = generator instanceof WebGpuPmremGenerator ? createNodePmremTarget(resolution) : undefined;
    let filtered: ReturnType<typeof generator.fromCubemap>;
    try {
      filtered =
        generator instanceof WebGpuPmremGenerator
          ? generator.fromCubemap(source, nodeTarget)
          : generator.fromCubemap(source);
    } catch (error) {
      nodeTarget?.dispose();
      throw error;
    } finally {
      generator.dispose();
    }
    // oxlint-disable-next-line react/immutability -- This effect owns the external Three scene's filtered environment and restores it on cleanup.
    scene.environment = filtered.texture;
    invalidate();
    return () => {
      if (scene.environment === filtered.texture) {
        scene.environment = source;
      }
      filtered.dispose();
    };
  }, [gl, invalidate, scene, resolution]);

  if (isViewportWebGpu(gl)) {
    return (
      <NodeLightingEnvironment resolution={resolution} near={near} far={far}>
        {children}
      </NodeLightingEnvironment>
    );
  }
  return (
    <Environment resolution={resolution} near={near} far={far}>
      {children}
    </Environment>
  );
}
