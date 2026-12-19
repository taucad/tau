import { Line2NodeMaterial } from '#graphics/three/materials/line2.material.js';
import { createSurfaceReuse, primeTargetDepth } from '#graphics/three/surface-reuse.js';
import { createViewportFxaa } from '#graphics/three/fxaa.js';
import { encodeFrameOutput } from '#graphics/three/frame-output.js';
import { scheduleCameraPreparation } from '#graphics/three/camera-preparation.js';
import type { ReactNode } from 'react';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import {
  BlendMode,
  NodeMaterial,
  QuadMesh,
  RenderTarget,
  RendererUtils,
  UnsignedByteType,
  NodeUpdateType,
} from 'three/webgpu';
import type { Node, NodeBuilder, WebGPURenderer } from 'three/webgpu';
import {
  clamp,
  colorToDirection,
  directionToColor,
  emissive,
  float,
  Fn,
  luminance,
  max,
  mix,
  mrt,
  normalView,
  output,
  pass,
  renderOutput,
  rtt,
  sample,
  screenUV,
  select,
  step,
  texture,
  uniform,
  vec3,
  vec4,
} from 'three/tsl';
// Tau's temporary copy of three r184's GTAO node with the smooth falloff. After the next three upgrade, delete it,
// use three's own node (`ao()` from three/addons/tsl/display/GTAONode.js) and retune the AO profile against it
// (Tau Brain research/three-upgrade-tech-debt.md § 2).
import { gtao } from '#graphics/three/gtao-node.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import type BloomNode from 'three/addons/tsl/display/BloomNode.js';
import type { GtaoNode } from '#graphics/three/gtao-node.js';
import { aoTexel, encodeAoNormal, loadAoNormal } from '#graphics/three/ao-normal.js';
import { createAoDenoise } from '#graphics/three/ao-denoise.js';
import {
  Mesh,
  AlwaysDepth,
  MaterialBlending,
  NoBlending,
  NormalBlending,
  WebGLCoordinateSystem,
  HalfFloatType,
  RedFormat,
  RGFormat,
  RGBAFormat,
  LinearSRGBColorSpace,
  NoToneMapping,
  NeutralToneMapping,
  SRGBColorSpace,
  DepthTexture,
  UnsignedInt248Type,
  DepthStencilFormat,
  Vector2,
  Vector3,
  Color,
} from 'three';
import type { Camera, Material, ToneMapping, WebGLRenderTarget, Scene } from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import type { CameraDriverSnapshot } from '@taucad/camera/machine';
import type { ThreeCamera } from '@taucad/three/camera';
import { toThreeRenderPoint } from '@taucad/three/spatial';
import { useCameraRetarget, useCameraRig, useGraphicsSelector } from '#hooks/use-graphics.jsx';
import { selectRestedPoseRevision } from '#machines/graphics.machine.js';
import { pixelsToWorldUnits } from '#graphics/three/utils/spatial.utils.js';
import { useOverlayDepthRestore } from '#graphics/three/scene-overlay.jsx';
import { viewerRenderProfile } from '@taucad/types/constants/viewer-render-profile';
import { defaultPostProcessingSettings, resolveAoWorldRadius } from '#graphics/three/post-processing-settings.js';
import type { PostProcessingSettings, ViewerAoRadiusReport } from '#graphics/three/post-processing-settings.js';
import { retireTransmissionCopy } from '#graphics/three/transmission-retirement.js';
import { createGtaoCameraAdapter } from '#graphics/three/gtao-depth-camera.js';
import { createPageBackground, createSceneBackgroundNode } from '#graphics/three/page-background-output.js';
import { createLogDepthAoAdapter } from '#graphics/three/gtao-log-depth.js';
import { hasVisibleEmissiveSource } from '#graphics/three/emissive-sources.js';

/**
 * Rendered frames between light-source checks while a pose episode is open. Moving parts change no material or
 * visibility, so playback and scrubbing need not walk the scene each frame; a light switched on meanwhile still glows
 * within a quarter second at 60 fps, and the frame after the pose rests checks again.
 */
const emissiveCheckStrideInMotion = 15;

type PostProcessingPipelineResources = Readonly<{
  camera: ThreeCamera;
  setCamera: (camera: ThreeCamera) => void;
  frame: LinearFrame;
  outputQuad: QuadMesh;
  renderEdges: () => void;
  prepareSurfaceReuse?: (width: number, height: number) => void;
  disposeSurfaceReuse?: () => void;
  aoNode?: GtaoNode;
  glowNode?: BloomNode;
  denoiseNode?: ReturnType<typeof createAoDenoise>;
  denoiseInput?: ReturnType<typeof rtt>;
  depthRestore: QuadMesh;
  depthRestoreMaterial: NodeMaterial;
  scenePass: ReturnType<typeof pass>;
  displayMode: { value: number };
  compositeStage: { value: number };
  updateAoCamera?: (camera: ThreeCamera) => void;
}>;

/** One linear, single-sample frame survives all CAD draws; only the final quad encodes output. */
type LinearFrame = {
  target: RenderTarget;
  output: QuadMesh;
  depth: QuadMesh;
  previousTarget: ReturnType<WebGPURenderer['getRenderTarget']>;
  pending: boolean;
  sharedDepth: boolean;
  depthPrepared: boolean;
};

// GTAO's sample falloff and the denoise depth acceptance both scale with the one screen-space radius.
const {
  falloffEndRatio: gtaoFalloffEndRatio,
  falloffRange: gtaoFalloffRange,
  denoiseDepthTolerance: aoDenoiseDepthTolerance,
  samples: gtaoSamples,
  resolutionScale: aoResolutionScale,
} = viewerRenderProfile.ambientOcclusion;
const { sourceThreshold: emissionSourceThreshold, bloom: emissionBloom } = viewerRenderProfile.emission;
const aoDisplayModes = { combined: 0, ao: 1, 'no-ao': 2 } as const;

const updateGtaoSpatialScale = ({
  at,
  resources,
  size,
  viewport,
  radius: radiusSetting,
  modelRadius,
  report,
}: {
  readonly at: Vector3;
  readonly resources: readonly PostProcessingPipelineResources[];
  readonly size: { readonly width: number; readonly height: number };
  readonly viewport: { readonly dpr: number };
  readonly radius: PostProcessingSettings['radiusCssPixels'];
  /** The model's bounding-sphere radius in render units. */
  readonly modelRadius: number;
  readonly report: ViewerAoRadiusReport;
}): void => {
  for (const resource of resources) {
    const worldPerCssPixel = pixelsToWorldUnits({ at, camera: resource.camera, pixels: 1, size, viewport });
    const radius = resolveAoWorldRadius(radiusSetting, {
      modelRadius,
      worldPerCssPixel,
      viewport: { width: size.width, height: size.height, dpr: viewport.dpr },
    });
    report.world = radius;
    report.cssPixels = radius / worldPerCssPixel;
    if (resource.aoNode) {
      resource.aoNode.radius.value = radius;
      if (resource.denoiseNode) {
        resource.denoiseNode.depthPhi.value = radius * aoDenoiseDepthTolerance;
      }
    }
  }
};

const createOutputQuad = (fragmentNode: NodeMaterial['fragmentNode'], depthMaterial?: NodeMaterial): QuadMesh => {
  const material = new NodeMaterial();
  material.fragmentNode = fragmentNode;
  material.depthTest = false;
  material.depthWrite = false;
  if (depthMaterial) {
    material.depthNode = depthMaterial.depthNode;
    material.depthTest = depthMaterial.depthTest;
    material.depthFunc = AlwaysDepth;
    material.depthWrite = true;
  }
  return new QuadMesh(material);
};

/**
 * Release the RTT resources omitted by Three r184's inherited Node.dispose.
 * @param input - Owned low-resolution AO intermediate, if this graph includes AO.
 */
const disposeOwnedRtt = (input: ReturnType<typeof rtt> | undefined): void => {
  if (!input) {
    return;
  }
  // Backport upstream RTTNode.dispose (Three 0978e2b62). A source-hash test guards
  // this private seam; remove the backport when upgrading to the upstream fix.
  // The quad geometry is shared by Three and must not be disposed here.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Exact installed RTTNode source is fingerprinted in the adjacent test.
  const owned = input as typeof input & {
    _quadMesh: { material: NodeMaterial };
  };
  input.renderTarget?.dispose();
  owned._quadMesh.material.dispose();
  input.dispose();
};

const createLinearFrame = (renderer: WebGPURenderer, toneMapping: ToneMapping): LinearFrame => {
  // Neutral tone mapping has already bounded the scene to display range. Hardware
  // sRGB storage preserves linear-light blending with half the color bandwidth.
  // Keep HDR storage for unbounded/other tone mappings until separately qualified.
  const compactFrame = toneMapping === NeutralToneMapping;
  const target = new RenderTarget(1, 1, {
    type: compactFrame ? UnsignedByteType : HalfFloatType,
    samples: 0,
    stencilBuffer: true,
  });
  target.texture.colorSpace = compactFrame ? SRGBColorSpace : LinearSRGBColorSpace;
  target.texture.name = 'Tau linear frame';
  target.depthTexture = new DepthTexture(1, 1, UnsignedInt248Type);
  target.depthTexture.format = DepthStencilFormat;
  const finalOutput = createOutputQuad(encodeFrameOutput(texture(target.texture), renderer.outputColorSpace));
  finalOutput.name = 'Tau final output';
  const depthMaterial = new NodeMaterial();
  depthMaterial.colorWrite = false;
  depthMaterial.depthTest = renderer.coordinateSystem === WebGLCoordinateSystem;
  depthMaterial.depthFunc = AlwaysDepth;
  depthMaterial.depthWrite = true;
  depthMaterial.depthNode = texture(target.depthTexture, screenUV);
  const frame: LinearFrame = {
    target,
    output: finalOutput,
    depth: new QuadMesh(depthMaterial),
    previousTarget: null,
    pending: false,
    sharedDepth: false,
    depthPrepared: false,
  };
  return frame;
};

const disposeLinearFrame = (frame: LinearFrame, renderer: WebGPURenderer): void => {
  if (frame.pending) {
    renderer.setRenderTarget(frame.previousTarget);
    frame.pending = false;
  }
  frame.target.dispose();
  (frame.output.material as NodeMaterial).dispose();
  (frame.depth.material as NodeMaterial).dispose();
};

/** Reacquire camera-dependent inputs once per composition, including same-frame preparation and capture. */
const updatePerComposition = (
  quad: QuadMesh,
  nodes: ReadonlyArray<ReturnType<typeof pass> | GtaoNode | BloomNode>,
): void => {
  const composition = { value: 0 };
  for (const node of nodes) {
    const update = node.updateBefore.bind(node);
    let acquired = -1;
    node.updateBeforeType = NodeUpdateType.OBJECT;
    node.updateBefore = (frame) => {
      if (acquired === composition.value) {
        return;
      }
      const previous = acquired;
      acquired = composition.value;
      try {
        return update(frame);
      } catch (error) {
        acquired = previous;
        throw error;
      }
    };
  }
  const render = quad.render.bind(quad);
  quad.render = (renderer) => {
    composition.value++;
    render(renderer);
  };
};

/**
 * Whether a draw blends over a surface whose depth it leaves in place: Three blends it (WebGPUPipelineUtils' own test)
 * and it writes no depth. Glazing and isolation-dimmed parts draw this way.
 * @param material - The material being drawn.
 * @returns Whether the texel's depth stays with the surface behind the draw.
 */
const blendsOverDepth = (material: Material): boolean =>
  !material.depthWrite &&
  material.blending !== NoBlending &&
  (material.blending !== NormalBlending || material.transparent);

/*
 * AO pairs each texel's depth with its normal, so the normal must stay with the surface that owns the depth. A draw that
 * blends over depth it does not write contributes zero colour and zero alpha to the normal attachment, which every
 * standard blend (normal, premultiplied, additive, subtractive) resolves to the destination: the opaque normal stays.
 * The ownership is a per-material constant folded at shader build, and the attachment follows material blending, so
 * opaque draws still write it without blending. AO then sees opaque surfaces only, as NanoRaster's AO depth pass does.
 */
// oxlint-disable-next-line eslint/new-cap -- Three TSL shader-function factory.
const normalOwnership = Fn((builder: NodeBuilder) => float(blendsOverDepth(builder.material) ? 0 : 1));
const normalBlending = new BlendMode(MaterialBlending);
/*
 * The emissive target keeps the emission of a light source seen through glass (a filament inside a bulb). Glass is drawn
 * after the opaque scene and owns nothing in this target unless it emits itself: blending over the target with alpha 0
 * leaves the source behind it, while every other draw writes alpha 1 and replaces what it covers.
 */
// oxlint-disable-next-line eslint/new-cap -- Three TSL shader-function factory.
const emissionOwnership = Fn((builder: NodeBuilder) => {
  const { material } = builder;
  const transmissive = 'transmission' in material && Number(material.transmission) > 0;
  return float(transmissive || blendsOverDepth(material) ? 0 : 1);
});
const emissionBlending = new BlendMode(NormalBlending);

const createPipelineResources = ({
  camera,
  gpuRenderer,
  scene,
  toneMapping,
  withAo,
  withEmission,
  antialias,
}: {
  readonly camera: ThreeCamera;
  readonly gpuRenderer: WebGPURenderer;
  readonly scene: Scene;
  readonly toneMapping: ToneMapping;
  readonly withAo: boolean;
  /** Draw light-source emission to its own target: it keeps AO off lit faces and feeds the selective glow. */
  readonly withEmission: boolean;
  /** Filter the beauty-only output with FXAA; off draws the tone-mapped scene pass as it is. */
  readonly antialias: boolean;
}): PostProcessingPipelineResources => {
  // Four decoded normal taps save memory on native GPU, but cost more than
  // hardware filtering on node WebGL2 in the matched 5K comparison.
  const compactNormals = gpuRenderer.coordinateSystem !== WebGLCoordinateSystem;
  const scenePass = pass(scene, camera, { samples: 0 });
  // One scene, two draw phases: CAD coverage is not input to AO or surface AA.
  // Preserve the renderer owner's depth-bias hook and restore it even after errors.
  let delegate: ReturnType<WebGPURenderer['getRenderObjectFunction']> = null;
  // oxlint-disable-next-line max-params -- Three's supported draw callback, without per-draw rest-array allocations.
  const surfaces: NonNullable<ReturnType<WebGPURenderer['getRenderObjectFunction']>> = (
    object,
    root,
    view,
    geometry,
    material,
    group,
    lights,
    clipping,
    passId,
  ) => {
    if (!(material instanceof Line2NodeMaterial)) {
      if (delegate) {
        delegate(object, root, view, geometry, material, group, lights, clipping, passId);
      } else {
        gpuRenderer.renderObject(object, root, view, geometry, material, group, lights, clipping, passId);
      }
    }
  };
  // oxlint-disable-next-line max-params -- Three's supported draw callback, without per-draw rest-array allocations.
  const edges: NonNullable<ReturnType<WebGPURenderer['getRenderObjectFunction']>> = (
    object,
    root,
    view,
    geometry,
    material,
    group,
    lights,
    clipping,
    passId,
  ) => {
    if (material instanceof Line2NodeMaterial) {
      if (delegate) {
        delegate(object, root, view, geometry, material, group, lights, clipping, passId);
      } else {
        gpuRenderer.renderObject(object, root, view, geometry, material, group, lights, clipping, passId);
      }
    }
  };
  const acquireSurfaces = scenePass.updateBefore.bind(scenePass);
  // The scene pass draws the page's backdrop behind the model, so glass refracts the gradient the page shows; only this
  // pass, so the edge, depth and overlay renders of the same scene keep their plain clear.
  const sceneBackground = createSceneBackgroundNode(scene);
  scenePass.updateBefore = (nodeFrame) => {
    delegate = gpuRenderer.getRenderObjectFunction();
    gpuRenderer.setRenderObjectFunction(surfaces);
    const { backgroundNode } = scene;
    if (scene.background instanceof Color) {
      scene.backgroundNode = sceneBackground;
    }
    try {
      return acquireSurfaces(nodeFrame);
    } finally {
      gpuRenderer.setRenderObjectFunction(delegate);
      delegate = null;
      scene.backgroundNode = backgroundNode;
    }
  };
  const renderEdges = (): void => {
    delegate = gpuRenderer.getRenderObjectFunction();
    const { background } = scene;
    const { autoClear } = gpuRenderer;
    const mapping = gpuRenderer.toneMapping;
    scene.background = null;
    gpuRenderer.autoClear = false;
    gpuRenderer.toneMapping = NoToneMapping;
    gpuRenderer.setRenderObjectFunction(edges);
    try {
      gpuRenderer.render(scene, scenePass.camera);
    } finally {
      gpuRenderer.setRenderObjectFunction(delegate);
      delegate = null;
      scene.background = background;
      gpuRenderer.autoClear = autoClear;
      gpuRenderer.toneMapping = mapping;
    }
  };
  let frame: LinearFrame | undefined;
  let aoNode: GtaoNode | undefined;
  let glowNode: BloomNode | undefined;
  let denoiseNode: ReturnType<typeof createAoDenoise> | undefined;
  let denoiseInput: ReturnType<typeof rtt> | undefined;
  let outputQuad: QuadMesh | undefined;
  let disposeSurfaceReuse: (() => void) | undefined;
  let prepareSurfaceReuse: ((width: number, height: number) => void) | undefined;
  let depthRestoreMaterial: NodeMaterial | undefined;
  try {
    frame = createLinearFrame(gpuRenderer, toneMapping);
    // Three r184 specializes positionViewDirection by projection but omits that kind
    // from the render-object key. Two bounded MRT identities give it distinct
    // shader contexts without duplicating any framebuffer attachment.
    const withNormal = withAo;
    const projectionOutputs = new Map<boolean, ReturnType<typeof mrt>>();
    // Only light sources reach the emissive target: the peak channel, so saturated lamps of any hue count.
    const sourceGate = step(emissionSourceThreshold, max(emissive.r, max(emissive.g, emissive.b)));
    const emissiveOutput: Readonly<Record<string, Node>> = withEmission
      ? { emissive: vec4(emissive.mul(sourceGate), max(emissionOwnership(), sourceGate)) }
      : {};
    const setCamera = (next: ThreeCamera): void => {
      const orthographic = 'isOrthographicCamera' in next && next.isOrthographicCamera;
      let outputs = projectionOutputs.get(orthographic);
      if (!outputs) {
        if (withNormal) {
          const owner = normalOwnership();
          outputs = mrt({
            output,
            ...emissiveOutput,
            normal: compactNormals
              ? vec4(encodeAoNormal(normalView).mul(owner), 0, owner)
              : vec4(directionToColor(normalView).mul(owner), owner),
          }).setBlendMode('normal', normalBlending);
        } else {
          outputs = mrt({ output, ...emissiveOutput });
        }
        if (withEmission) {
          outputs.setBlendMode('emissive', emissionBlending);
        }
        projectionOutputs.set(orthographic, outputs);
      }
      scenePass.camera = next;
      scenePass.setMRT(outputs);
    };
    setCamera(camera);

    // Retain the existing node WebGL2 D24S8 ownership. A copied-depth control
    // also reproduces the packaged cap-rim history defect, so duplicating this
    // attachment is not an established repair. Native keeps independent depth.
    frame.sharedDepth = gpuRenderer.coordinateSystem === WebGLCoordinateSystem;
    if (frame.sharedDepth) {
      scenePass.renderTarget.stencilBuffer = true;
      const depth = scenePass.getTexture('depth');
      depth.format = DepthStencilFormat;
      depth.type = UnsignedInt248Type;
      frame.target.depthTexture = depth as DepthTexture;
      (frame.depth.material as NodeMaterial).depthNode = texture(depth, screenUV);
      const acquire = scenePass.updateBefore.bind(scenePass);
      scenePass.updateBefore = (nodeFrame) => {
        const previousDepth = gpuRenderer.autoClearDepth;
        const previousStencil = gpuRenderer.autoClearStencil;
        gpuRenderer.autoClearDepth = true;
        gpuRenderer.autoClearStencil = true;
        try {
          return acquire(nodeFrame);
        } finally {
          gpuRenderer.autoClearDepth = previousDepth;
          gpuRenderer.autoClearStencil = previousStencil;
        }
      };
    }

    const scenePassColor = scenePass.getTextureNode('output');
    const scenePassDepth = scenePass.getTextureNode('depth');
    const showPage = createPageBackground({
      scene,
      depth: scenePassDepth,
      reversedDepth: gpuRenderer.reversedDepthBuffer,
      toneMapping,
    });

    depthRestoreMaterial = new NodeMaterial();
    depthRestoreMaterial.colorWrite = false;
    // GL suppresses writes when its depth test is disabled; enable AlwaysDepth there.
    // Native GPU uses compare-always with depthTest=false, avoiding reversed-Z
    // remapping of explicit AlwaysDepth in Three r184.
    depthRestoreMaterial.depthTest = gpuRenderer.coordinateSystem === WebGLCoordinateSystem;
    depthRestoreMaterial.depthFunc = AlwaysDepth;
    depthRestoreMaterial.depthWrite = true;
    /* oxlint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access -- TSL texture node fluent API */
    depthRestoreMaterial.depthNode = scenePassDepth.sample(screenUV);
    const depthRestore = new QuadMesh(depthRestoreMaterial);

    const displayMode = uniform(0);
    const compositeStage = uniform(0);
    /* oxlint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-member-access -- TSL fluent builder is typed as `any` in `@types/three`. */
    const scenePassEmission = withEmission ? scenePass.getTextureNode('emissive') : undefined;
    glowNode = scenePassEmission
      ? bloom(scenePassEmission, emissionBloom.strength, emissionBloom.radius, 0)
      : undefined;
    // Three r184 types omit BloomNode.getTextureNode; sampling through it keeps the blur in the composition graph.
    const glowTexture = (
      glowNode as unknown as { getTextureNode?: () => ReturnType<typeof texture> } | undefined
    )?.getTextureNode?.();
    // Screen-blend the tone-mapped glow after the page restore, so a lamp's halo also reaches over the page.
    const addGlow = (uv: Node<'vec2'>, beauty: Node<'vec4'>): Node<'vec4'> => {
      if (!glowTexture) {
        return beauty;
      }
      const glow = renderOutput(vec4(glowTexture.sample(uv).rgb, 1), toneMapping, LinearSRGBColorSpace);
      return vec4(beauty.rgb.oneMinus().mul(glow.rgb.oneMinus()).oneMinus(), beauty.a);
    };
    /* oxlint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-member-access */
    const compositionNodes = glowNode ? [scenePass, glowNode] : [scenePass];
    if (!withAo) {
      const toneMapped = (uv: Node<'vec2'>): Node<'vec4'> => {
        const encoded: Node = renderOutput(scenePassColor.sample(uv), toneMapping, LinearSRGBColorSpace);
        return addGlow(uv, showPage(uv, encoded as Node<'vec4'>));
      };
      outputQuad = createOutputQuad(
        antialias ? createViewportFxaa(scenePassColor, toneMapped) : toneMapped(screenUV),
        frame.sharedDepth ? undefined : depthRestoreMaterial,
      );
      updatePerComposition(outputQuad, compositionNodes);
      return {
        get camera() {
          return scenePass.camera as ThreeCamera;
        },
        setCamera,
        frame,
        outputQuad,
        renderEdges,
        glowNode,
        depthRestore,
        depthRestoreMaterial,
        scenePass,
        displayMode,
        compositeStage,
      };
    }
    scenePass.getTexture('normal').type = UnsignedByteType;
    scenePass.getTexture('normal').format = compactNormals ? RGFormat : RGBAFormat;
    // AO consumers want one surface per texel: depth and normal always come from the same texel.
    const normalTexture = scenePass.getTextureNode('normal');
    const scenePassNormal = sample((uv) =>
      compactNormals
        ? loadAoNormal(normalTexture, uv)
        : colorToDirection(normalTexture.load(aoTexel(normalTexture, uv))),
    );
    const loadDepth = (uv: Node): Node<'float'> => scenePassDepth.load(aoTexel(scenePassDepth, uv)).r;

    // GTAO rejects forward depth >= 1 as background. Pair 1-depth with
    // forward projection matrices; changing only the samples corrupts positions.
    const logDepth = gpuRenderer.logarithmicDepthBuffer
      ? createLogDepthAoAdapter(camera, sample(loadDepth))
      : undefined;
    const aoCamera = logDepth ?? createGtaoCameraAdapter(camera, gpuRenderer.reversedDepthBuffer);
    // oxlint-disable-next-line @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access -- TSL texture node fluent API.
    const aoDepth =
      logDepth?.forwardDepth ??
      sample((uv) => (gpuRenderer.reversedDepthBuffer ? loadDepth(uv).oneMinus() : loadDepth(uv)));
    aoNode = gtao(logDepth?.gtaoDepth ?? aoDepth, scenePassNormal, aoCamera.camera as Camera);
    aoNode.resolutionScale = aoResolutionScale;
    // Temporal direction rotation shimmers under `frameloop='demand'` because the
    // viewport never accumulates frame-to-frame.
    aoNode.useTemporalFiltering = false;
    aoNode.samples.value = gtaoSamples;
    aoNode.distanceFallOff.value = defaultPostProcessingSettings.gtaoDistanceFalloff;
    // Tau's GTAO node replaces three's hard thickness slab with XeGTAO's smooth 3D-distance falloff; both
    // values are multiples of the radius uniform, so they stay fixed while the radius follows the camera.
    aoNode.falloffEnd.value = gtaoFalloffEndRatio;
    aoNode.falloffRange.value = gtaoFalloffRange;

    const aoTexture = aoNode.getTextureNode();
    // GTAO is a stochastic estimate, not a finished visibility image. FXAA cannot
    // remove its interior noise. Filter with the same forward depth/camera pair,
    // reusing the scene MRT instead of rasterising geometry again.
    denoiseNode = createAoDenoise({
      texture: aoTexture,
      depth: aoDepth,
      normal: scenePassNormal,
      camera: aoCamera.camera as Camera,
    });
    /* oxlint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-member-access -- TSL fluent builder (`.mul`, `.sample`) is typed as `any` in `@types/three`; the runtime shape is verified via the unit + snapshot tests. */
    const denoiseTargetOptions = {
      type: HalfFloatType,
      format: RedFormat,
      depthBuffer: false,
      stencilBuffer: false,
    };
    denoiseInput = rtt(denoiseNode.visibility(screenUV), 1, 1, denoiseTargetOptions);
    // Filter at the AO budget, then reconstruct with depth/normal-aware weights. Bilinear
    // reconstruction smeared contact shading across silhouettes in 2x2 blocks; the joint
    // upsample costs about what texel-exact normals save in the denoiser.
    const composedSample = (uv: Node<'vec2'>): Node<'vec4'> => {
      // Materialize tone-mapped surface/AO once before filtering the stored color.
      // CAD line color never enters surface composition or its filter.
      const color = scenePassColor.sample(uv);
      const aoFactor = select<'float'>(
        aoNode!.scale.greaterThan(0),
        denoiseNode!.upsample(denoiseInput!, uv, !frame!.sharedDepth),
        float(1),
      );
      // Emitted light is not occluded: lift AO towards 1 by the emitted share of the pixel.
      const emittedShare = scenePassEmission
        ? clamp(luminance(scenePassEmission.sample(uv).rgb).div(luminance(color.rgb).max(1e-4)), 0, 1)
        : float(0);
      const visibility = select<'float'>(displayMode.equal(2), float(1), mix(aoFactor, float(1), emittedShare));
      const beforeTone = select<'float'>(compositeStage.equal(0), visibility, float(1));
      const afterTone = select<'float'>(compositeStage.equal(1), visibility, float(1));
      const beauty = addGlow(
        uv,
        showPage(
          uv,
          renderOutput(color.mul(vec4(vec3(beforeTone), 1)), toneMapping, LinearSRGBColorSpace).mul(
            vec4(vec3(afterTone), 1),
          ),
        ),
      );
      return mix(beauty, vec4(vec3(aoFactor), color.a), select<'float'>(displayMode.equal(1), float(1), float(0)));
    };
    // Composition is color-only; the filter writes the reuse view's own depth.
    outputQuad = createOutputQuad(composedSample(screenUV));
    const composedTarget = frame.target;
    composedTarget.texture.name = 'Tau composed surface';
    const reuse = createSurfaceReuse({
      renderer: gpuRenderer,
      scene: scenePass.renderTarget,
      composed: composedTarget,
    });
    const reuseTarget = reuse.target;
    frame.target = reuseTarget;
    (frame.output.material as NodeMaterial).fragmentNode = encodeFrameOutput(
      texture(reuseTarget.texture),
      gpuRenderer.outputColorSpace,
    );
    const filtered = createOutputQuad(
      createViewportFxaa(texture(composedTarget.texture)),
      frame.sharedDepth ? undefined : depthRestoreMaterial,
    );
    filtered.name = 'Tau reused surface FXAA';
    const compose = outputQuad.render.bind(outputQuad);
    outputQuad.render = (renderer) => {
      reuse.render(
        () => {
          compose(renderer);
        },
        () => {
          filtered.render(renderer);
        },
      );
    };
    prepareSurfaceReuse = (width, height) => {
      reuse.prepare(width, height);
      frame!.depthPrepared = true;
    };
    disposeSurfaceReuse = () => {
      composedTarget.dispose();
      (filtered.material as NodeMaterial).dispose();
    };
    /* oxlint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-member-access */
    // Camera preparation can reuse this graph within Three's current animation
    // frame. Reused scene color needs fresh inputs for the next camera;
    // nested AO/filter draws still share a single scene acquisition.
    updatePerComposition(outputQuad, [...compositionNodes, aoNode]);

    return {
      get camera() {
        return scenePass.camera as ThreeCamera;
      },
      setCamera,
      frame,
      outputQuad,
      renderEdges,
      aoNode,
      glowNode,
      denoiseNode,
      denoiseInput,
      depthRestore,
      depthRestoreMaterial,
      scenePass,
      displayMode,
      compositeStage,
      updateAoCamera: aoCamera.update,
      prepareSurfaceReuse,
      disposeSurfaceReuse,
    };
  } catch (error) {
    if (frame) {
      disposeLinearFrame(frame, gpuRenderer);
    }
    disposeSurfaceReuse?.();
    depthRestoreMaterial?.dispose();
    (outputQuad?.material as NodeMaterial | undefined)?.dispose();
    disposeOwnedRtt(denoiseInput);
    aoNode?.dispose();
    glowNode?.dispose();
    retireTransmissionCopy(scenePass.renderTarget);
    scenePass.dispose();
    throw error;
  }
};

const disposePipelineResources = (
  resources: readonly PostProcessingPipelineResources[],
  renderer: WebGPURenderer,
): void => {
  for (const resource of resources) {
    disposeLinearFrame(resource.frame, renderer);
    resource.disposeSurfaceReuse?.();
    (resource.outputQuad.material as NodeMaterial).dispose();
    disposeOwnedRtt(resource.denoiseInput);
    resource.aoNode?.dispose();
    resource.glowNode?.dispose();
    resource.depthRestoreMaterial.dispose();
    retireTransmissionCopy(resource.scenePass.renderTarget);
    resource.scenePass.dispose();
  }
};

type PostProcessingWebGpuProperties = Readonly<{
  settings?: Partial<PostProcessingSettings>;
  /** Off keeps the tone-mapped scene pass and drops AO (a software adapter cannot afford it). */
  aoAllowed: boolean;
  /** Render the alternate projection once after a quiet frame, so the first camera switch is warm. Default on. */
  speculativePreparation?: boolean;
  /**
   * Filter the beauty-only output with FXAA. Default on. Off for a software rasterizer: the filter's unrolled taps,
   * each tone-mapping its sample, take a software adapter tens of seconds to compile before the first frame shows.
   */
  antialiasAllowed?: boolean;
  toneMapping: ToneMapping;
  /** The model's bounding-sphere radius in meters, for the `'model'` AO radius; 0 before a model is measured. */
  modelRadiusMeters?: number;
}>;

function PostProcessingWebGpuActive({
  settings,
  aoAllowed,
  speculativePreparation = true,
  antialiasAllowed = true,
  toneMapping,
  modelRadiusMeters = 0,
}: PostProcessingWebGpuProperties): ReactNode {
  const { gl, scene, invalidate, size, viewport } = useThree();
  const { aoEnabled, aoCompositeStage, radiusCssPixels, gtaoIntensity, gtaoDistanceFalloff, displayMode } = {
    ...defaultPostProcessingSettings,
    ...settings,
  };
  const cameraRig = useCameraRig();
  const resourcesRef = useRef(new Map<Camera, PostProcessingPipelineResources>());
  const selectedCameraRef = useRef<ThreeCamera>(cameraRig.activeCamera);
  const targetRef = useRef(new Vector3());
  const aoRadiusReportRef = useRef<ViewerAoRadiusReport>({ world: 0, cssPixels: 0 });
  const frameRef = useRef<LinearFrame | undefined>(undefined);
  const drawingSize = useRef(new Vector2());
  const preparationRef = useRef<ReturnType<typeof scheduleCameraPreparation> | undefined>(undefined);
  const withAo = aoAllowed && aoEnabled && displayMode !== 'no-ao';
  // The emissive target and glow cost a full-resolution attachment and a blur chain: only models with a lit source
  // pay for them. Rendered frames re-check (every few frames while parts move), so a lamp switched on or loaded later
  // rebuilds the graph once.
  const [withEmission, setWithEmission] = useState(() => hasVisibleEmissiveSource(scene));
  const isPoseMoving = useGraphicsSelector(selectRestedPoseRevision) === undefined;
  const framesSinceEmissiveCheckRef = useRef(0);
  // A rested pose draws one frame, so the light-source check skipped in motion runs again on a canvas that may stop.
  useLayoutEffect(() => {
    if (!isPoseMoving) {
      invalidate();
    }
  }, [invalidate, isPoseMoving]);

  // Only the current endpoint is needed now. The other projection is created on its first frame.
  // AO changes replace the endpoint resources, so beauty-only scenes own no normal attachment or GTAO graph.
  useLayoutEffect(() => {
    const resources = resourcesRef.current;
    try {
      const camera = selectedCameraRef.current;
      resources.set(
        camera,
        createPipelineResources({
          camera,
          gpuRenderer: gl as unknown as WebGPURenderer,
          scene,
          toneMapping,
          withAo,
          withEmission,
          antialias: antialiasAllowed,
        }),
      );
      invalidate();
    } catch (error) {
      console.error('Failed to create WebGPU post-processing pipeline', error);
    }
    return () => {
      disposePipelineResources([...resources.values()], gl as unknown as WebGPURenderer);
      frameRef.current = undefined;
      resources.clear();
    };
  }, [antialiasAllowed, gl, invalidate, scene, toneMapping, withAo, withEmission]);

  const updateAoSettings = useCallback(
    (selected: PostProcessingPipelineResources): void => {
      if (!selected.aoNode) {
        return;
      }
      selected.aoNode.resolutionScale = aoResolutionScale;
      if (selected.denoiseNode) {
        // One AO texel per tap, matching the half drawing-buffer estimate.
        selected.denoiseNode.step.value.set(
          1 / aoResolutionScale / (size.width * viewport.dpr),
          1 / aoResolutionScale / (size.height * viewport.dpr),
        );
      }
      if (selected.denoiseInput) {
        // Estimate and smooth at half drawing-buffer resolution, including on Retina displays.
        // r184 RTTNode has no resolutionScale. Own physical dimensions explicitly;
        // its pixelRatio stays 1 and ordinary frames never resize the allocation.
        const width = Math.max(1, Math.ceil(size.width * viewport.dpr * aoResolutionScale));
        const height = Math.max(1, Math.ceil(size.height * viewport.dpr * aoResolutionScale));
        if (selected.denoiseInput.width !== width || selected.denoiseInput.height !== height) {
          selected.denoiseInput.setSize(width, height);
        }
      }
      selected.aoNode.scale.value = gtaoIntensity;
      selected.aoNode.distanceFallOff.value = gtaoDistanceFalloff;
      selected.displayMode.value = aoDisplayModes[displayMode];
      selected.compositeStage.value = aoCompositeStage === 'display' ? 1 : 0;
      updateGtaoSpatialScale({
        at: targetRef.current,
        resources: [selected],
        size,
        viewport,
        radius: radiusCssPixels,
        modelRadius: modelRadiusMeters / cameraRig.renderFrame.metersPerRenderUnit,
        report: aoRadiusReportRef.current,
      });
      selected.updateAoCamera?.(selected.camera);
    },
    [
      aoCompositeStage,
      cameraRig,
      displayMode,
      gtaoDistanceFalloff,
      gtaoIntensity,
      modelRadiusMeters,
      radiusCssPixels,
      size,
      viewport,
    ],
  );

  useLayoutEffect(() => {
    // oxlint-disable-next-line react/immutability -- Publishes the resolved radius for calibration and diagnostics.
    scene.userData['aoRadius'] = aoRadiusReportRef.current;
    return () => {
      if (scene.userData['aoRadius'] === aoRadiusReportRef.current) {
        delete scene.userData['aoRadius'];
      }
    };
  }, [scene]);

  useLayoutEffect(() => {
    const selected = resourcesRef.current.get(selectedCameraRef.current);
    if (selected) {
      updateAoSettings(selected);
    }
    invalidate();
  }, [invalidate, updateAoSettings]);

  useLayoutEffect(() => {
    const renderer = gl as unknown as WebGPURenderer;
    if (!speculativePreparation || !(renderer.domElement instanceof HTMLCanvasElement)) {
      return;
    }
    const preparation = scheduleCameraPreparation(renderer.domElement, () => {
      const selected = resourcesRef.current.get(selectedCameraRef.current);
      if (!selected || selected.frame.pending) {
        return false;
      }
      // Bound speculative work to a small opaque scene. Transmission can retain
      // per-camera resources; it remains demand-only until separately qualified.
      const eligibility = { surfaces: 0, transmission: false };
      scene.traverseVisible((object) => {
        if (object instanceof Mesh && !(object instanceof QuadMesh)) {
          eligibility.surfaces++;
          const materials = Array.isArray(object.material) ? object.material : [object.material];
          eligibility.transmission ||= materials.some(
            (material) => 'transmission' in material && Number(material.transmission) > 0,
          );
        }
      });
      if (eligibility.surfaces === 0) {
        return false;
      }
      if (eligibility.surfaces > 128 || eligibility.transmission) {
        return true;
      }
      const active = selected.camera;
      const alternate =
        active === cameraRig.orthographicCamera ? cameraRig.perspectiveCamera : cameraRig.orthographicCamera;
      const saved = RendererUtils.saveRendererState(renderer);
      const clearDepth = renderer.autoClearDepth;
      const clearStencil = renderer.autoClearStencil;
      const clearColor = renderer.autoClearColor;
      try {
        selected.setCamera(alternate);
        selected.updateAoCamera?.(alternate);
        renderer.setRenderTarget(selected.frame.target);
        renderer.autoClear = true;
        // Exact live pass context, with no second graph or final canvas draw.
        selected.outputQuad.render(renderer);
      } finally {
        selected.setCamera(active);
        selected.updateAoCamera?.(active);
        RendererUtils.restoreRendererState(renderer, saved);
        renderer.autoClearDepth = clearDepth;
        renderer.autoClearStencil = clearStencil;
        renderer.autoClearColor = clearColor;
        invalidate();
      }
      return true;
    });
    preparationRef.current = preparation;
    return () => {
      preparation.dispose();
      preparationRef.current = undefined;
    };
  }, [cameraRig, gl, invalidate, scene, speculativePreparation, toneMapping, withAo, withEmission]);

  const retarget = useCallback(
    (camera: ThreeCamera, snapshot: CameraDriverSnapshot): void => {
      if (selectedCameraRef.current !== camera) {
        const previous = resourcesRef.current.get(selectedCameraRef.current);
        if (previous) {
          // Keep the complete live graph: no target disposal or second
          // 5K endpoint. AO reads stable matrices updated from this scene camera.
          previous.setCamera(camera);
          resourcesRef.current.delete(selectedCameraRef.current);
          resourcesRef.current.set(camera, previous);
        }
      }
      selectedCameraRef.current = camera;
      const target = toThreeRenderPoint({
        renderFrame: cameraRig.renderFrame,
        pointMeters: snapshot.view.target,
      });
      targetRef.current.set(target.x, target.y, target.z);
    },
    [cameraRig],
  );
  useCameraRetarget(retarget);

  const restoreDepth = useCallback(
    (target?: WebGLRenderTarget): void => {
      const selected = resourcesRef.current.get(selectedCameraRef.current);
      if (!selected) {
        return;
      }
      const renderer = gl as unknown as WebGPURenderer;
      const previousTarget = renderer.getRenderTarget();
      const previousAutoClear = renderer.autoClear;
      const frame = frameRef.current;
      // The composite already installed scene depth. Do not overwrite later cap writes.
      if (!target && frame?.pending) {
        return;
      }
      renderer.autoClear = false;
      renderer.setRenderTarget(target ?? null);
      try {
        (frame?.pending ? frame.depth : selected.depthRestore).render(renderer);
      } finally {
        renderer.setRenderTarget(previousTarget);
        renderer.autoClear = previousAutoClear;
      }
    },
    [gl],
  );
  useOverlayDepthRestore(restoreDepth);

  useFrame((state) => {
    framesSinceEmissiveCheckRef.current++;
    if (!isPoseMoving || framesSinceEmissiveCheckRef.current >= emissiveCheckStrideInMotion) {
      framesSinceEmissiveCheckRef.current = 0;
      const emitting = hasVisibleEmissiveSource(scene);
      if (emitting !== withEmission) {
        setWithEmission(emitting);
      }
    }
    const camera = selectedCameraRef.current;
    let selected = resourcesRef.current.get(camera);
    if (!selected) {
      selected = createPipelineResources({
        camera,
        gpuRenderer: state.gl as unknown as WebGPURenderer,
        scene,
        toneMapping,
        withAo,
        withEmission,
        antialias: antialiasAllowed,
      });
      resourcesRef.current.set(camera, selected);
    }
    updateAoSettings(selected);
    const renderer = state.gl as unknown as WebGPURenderer;
    const { frame } = selected;
    frameRef.current = frame;
    // Recover the destination if a later subscriber aborted the preceding frame.
    if (frame.pending) {
      renderer.setRenderTarget(frame.previousTarget);
    }
    frame.previousTarget = renderer.getRenderTarget();
    renderer.getDrawingBufferSize(drawingSize.current);
    selected.prepareSurfaceReuse?.(drawingSize.current.x, drawingSize.current.y);
    if (frame.sharedDepth) {
      if (
        !frame.depthPrepared ||
        frame.target.width !== drawingSize.current.x ||
        frame.target.height !== drawingSize.current.y
      ) {
        // Both targets belong to this graph. Retire both before reinitializing
        // either, then consume the frame's first-draw depth clear before scene writes.
        selected.scenePass.renderTarget.setSize(drawingSize.current.x, drawingSize.current.y);
        frame.target.setSize(drawingSize.current.x, drawingSize.current.y);
        renderer.initRenderTarget(selected.scenePass.renderTarget);
        renderer.initRenderTarget(frame.target);
        primeTargetDepth(renderer, frame.target);
        frame.depthPrepared = true;
      }
    } else {
      frame.target.setSize(drawingSize.current.x, drawingSize.current.y);
    }
    frame.pending = true;
    renderer.setRenderTarget(frame.target);
    const previousAutoClear = renderer.autoClear;
    renderer.autoClear = true;
    const previousAutoClearDepth = renderer.autoClearDepth;
    const previousAutoClearStencil = renderer.autoClearStencil;
    if (frame.sharedDepth) {
      // The scene clears its authoritative attachment; composition preserves it.
      renderer.autoClearDepth = false;
      renderer.autoClearStencil = false;
    }
    try {
      selected.outputQuad.render(renderer);
    } catch (error) {
      renderer.setRenderTarget(frame.previousTarget);
      frame.pending = false;
      throw error;
    } finally {
      renderer.autoClear = previousAutoClear;
      renderer.autoClearDepth = previousAutoClearDepth;
      renderer.autoClearStencil = previousAutoClearStencil;
    }
  }, 1);

  // Caps write depth at 1.2. Analytic CAD edges consume that depth after surface AO/AA,
  // before emphasis at 1.4/1.5. All still blend in the one linear frame target.
  useFrame(() => {
    const selected = resourcesRef.current.get(selectedCameraRef.current);
    if (selected?.frame.pending) {
      selected.renderEdges();
    }
  }, 1.3);

  // Emphasis, grid, handles and gizmo also avoid the surface AA filter.
  useFrame(() => {
    const frame = frameRef.current;
    if (!frame?.pending) {
      return;
    }
    const renderer = gl as unknown as WebGPURenderer;
    const previousColorSpace = renderer.outputColorSpace;
    const previousToneMapping = renderer.toneMapping;
    const previousAutoClear = renderer.autoClear;
    try {
      renderer.setRenderTarget(frame.previousTarget);
      renderer.outputColorSpace = LinearSRGBColorSpace;
      renderer.toneMapping = NoToneMapping;
      renderer.autoClear = true;
      frame.output.render(renderer);
    } finally {
      renderer.setRenderTarget(frame.previousTarget);
      renderer.outputColorSpace = previousColorSpace;
      renderer.toneMapping = previousToneMapping;
      renderer.autoClear = previousAutoClear;
      frame.pending = false;
    }
    preparationRef.current?.onFrame();
  }, 3.5);
  return null;
}

// eslint-disable-next-line @typescript-eslint/naming-convention -- WebGPU acronym matches three.js / browser API naming
export function PostProcessingWebGPU(properties: PostProcessingWebGpuProperties): ReactNode {
  const { gl } = useThree();

  if (!('isWebGPURenderer' in gl) || !gl.isWebGPURenderer) {
    return null;
  }

  return <PostProcessingWebGpuActive {...properties} />;
}
