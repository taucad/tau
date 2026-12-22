/* oxlint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-explicit-any -- the scene pass, GTAO and their texture nodes are untyped TSL. */
/**
 * Blueprint WP-14 harness rows on a software adapter: the field against a meshed reference of the same shape, in the
 * scene pass with Tau's MRT normal target, Tau's GTAO node and Tau's infinite grid, both cameras. The tolerances are
 * S-02's, declared before it measured (spike report, "Results"); the meshed reference is a finely tessellated sphere,
 * because the field mesher is stage 2 (WP-11).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AmbientLight,
  BoxGeometry,
  Color,
  CylinderGeometry,
  DirectionalLight,
  FloatType,
  Group,
  Mesh,
  NoColorSpace,
  NoToneMapping,
  OrthographicCamera,
  PerspectiveCamera,
  PlaneGeometry,
  PointLight,
  RGFormat,
  RenderTarget,
  Scene,
  SphereGeometry,
  UnsignedByteType,
  Vector3,
} from 'three';
import type { Camera, Light } from 'three';
import { MeshStandardNodeMaterial, RenderPipeline, WebGPURenderer } from 'three/webgpu';
import { mrt, normalView, output, pass, sample, screenUV, vec3, vec4 } from 'three/tsl';
import type { Node, NodeMaterial } from 'three/webgpu';
import { createFieldProgram } from '@taucad/field-core';
import { installWebGpuDepthSampling } from '#graphics/three/webgpu-depth-sampling.js';
import { installWebGpuStencilState } from '#graphics/three/webgpu-stencil-state.js';
import { aoTexel, encodeAoNormal, loadAoNormal } from '#graphics/three/ao-normal.js';
import { GroundOcclusionLight, registerGroundOcclusion } from '#graphics/three/ground/ground-occlusion.js';
import { collectGroundCasters, groundCasterBounds, mergeGroundCasters } from '#graphics/three/ground/ground-caster.js';
import { groundBasis, keyLightDirection, resolveGroundFrame } from '#graphics/three/ground/ground-frame.js';
import { KeyLight } from '#graphics/three/ground/ground-self-shadow.js';
import type { KeyLightSurfaces } from '#graphics/three/ground/ground-self-shadow.js';
import { gtao } from '#graphics/three/gtao-node.js';
import { createGtaoCameraAdapter } from '#graphics/three/gtao-depth-camera.js';
import { createInfiniteGridNodeMaterial } from '#graphics/three/materials/infinite-grid-material.node.js';
import { createFieldPresenter } from '#graphics/three/materials/field-presenter.node.js';
import type { FieldPresenter } from '#graphics/three/materials/field-presenter.node.js';

// A row of RGBA8 texels must be a multiple of 256 bytes for an unpadded WebGPU readback.
const width = 192;
const height = 144;

/** The ball, in module millimetres: it sinks 10 mm into the floor, so GTAO has a crease to darken. */
const radius = 12;
const centreZ = 2;

/** The ball's material, linear RGB as the contract's `material` returns it: a red dielectric, far from the grid's green. */
const ballColor = [0.7, 0.25, 0.15] as const;
const ballRoughness = 0.55;

const ballProgram = () =>
  createFieldProgram({
    code: [
      'struct m_Material { color: vec3f, roughness: f32, metallic: f32 }',
      `fn m_field(p: vec3f) -> f32 { return length(p - vec3f(0.0, 0.0, ${centreZ.toFixed(1)})) - ${radius.toFixed(1)}; }`,
      `fn m_material(p: vec3f) -> m_Material { return m_Material(vec3f(${ballColor.join(', ')}), ${String(ballRoughness)}, 0.0); }`,
    ].join('\n'),
    entries: { field: 'm_field', material: 'm_material' },
    uniforms: [],
    bounds: { min: [-14, -14, centreZ - 14], max: [14, 14, centreZ + 14] },
    part: { id: 'ball', name: 'Ball' },
  });

const createPerspective = (): PerspectiveCamera => {
  const camera = new PerspectiveCamera(32, width / height, 0.01, 10);
  camera.up.set(0, 0, 1);
  camera.position.set(0.04, -0.055, 0.042);
  camera.lookAt(0, 0, 0.004);
  camera.updateMatrixWorld(true);
  return camera;
};

const createOrthographic = (): OrthographicCamera => {
  const half = 0.017;
  const camera = new OrthographicCamera((-half * width) / height, (half * width) / height, half, -half, 0.01, 10);
  camera.up.set(0, 0, 1);
  camera.position.set(0.04, -0.055, 0.042);
  camera.lookAt(0, 0, 0.004);
  camera.updateMatrixWorld(true);
  return camera;
};

type Ray = { origin: Vector3; direction: Vector3 };

/** The world ray through a pixel's centre, rows top first, from the camera's frustum (not its projection matrix, which the renderer rewrites for reversed depth). */
const pixelRay = (camera: Camera, x: number, y: number): Ray => {
  const ndcX = ((x + 0.5) / width) * 2 - 1;
  const ndcY = 1 - ((y + 0.5) / height) * 2;
  if ((camera as OrthographicCamera).isOrthographicCamera) {
    const ortho = camera as OrthographicCamera;
    return {
      origin: new Vector3(
        (ndcX * (ortho.right - ortho.left)) / 2 / ortho.zoom,
        (ndcY * (ortho.top - ortho.bottom)) / 2 / ortho.zoom,
        0,
      ).applyMatrix4(camera.matrixWorld),
      direction: new Vector3(0, 0, -1).transformDirection(camera.matrixWorld),
    };
  }
  const perspective = camera as PerspectiveCamera;
  const tan = Math.tan((perspective.fov * Math.PI) / 360);
  return {
    origin: camera.getWorldPosition(new Vector3()),
    direction: new Vector3(ndcX * tan * perspective.aspect, ndcY * tan, -1).transformDirection(camera.matrixWorld),
  };
};

/**
 * What a pixel's ray meets first: the ball above the plane z = 0, the plane over the ball's lower part, the plane
 * alone, or nothing (also the crease band and the frame beyond the floor).
 */
type Kind = 'ball' | 'under' | 'plane' | 'none';

/** The CPU expectation per pixel, in world metres. A ball hit below z = 0 lies under the plane, which the ray met first. */
const classify = (camera: Camera): Array<{ kind: Kind }> => {
  const centre = new Vector3(0, 0, centreZ / 1000);
  const r = radius / 1000;
  const result: Array<{ kind: Kind }> = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const { origin, direction } = pixelRay(camera, x, y);
      const oc = origin.clone().sub(centre);
      const b = oc.dot(direction);
      const disc = b * b - (oc.lengthSq() - r * r);
      const tBall = disc >= 0 ? -b - Math.sqrt(disc) : undefined;
      const tPlane = direction.z === 0 ? undefined : -origin.z / direction.z;
      const ballZ = tBall === undefined ? undefined : origin.z + direction.z * tBall;
      const onFloor =
        tPlane !== undefined &&
        tPlane > 0 &&
        Math.abs(origin.x + direction.x * tPlane) < 0.04 &&
        Math.abs(origin.y + direction.y * tPlane) < 0.04;
      // The crease where the ball meets the plane is a band, not a line: within 0.5 mm it is no one's interior.
      let kind: Kind = onFloor ? 'plane' : 'none';
      if (ballZ !== undefined && tBall !== undefined) {
        // Tau's grid sits behind its plane by its polygon offset (five depth slopes, about 2 mm at these views), so
        // that a part face on the plane hides it: a surface less than 3 mm behind the plane along the ray is no one's.
        const isUnder = ballZ < -0.0005 && tPlane !== undefined && tBall - tPlane > 0.003;
        kind = ballZ > 0.0005 ? 'ball' : isUnder ? 'under' : 'none';
      }
      result.push({ kind });
    }
  }
  return result;
};

/** Whether a pixel's 3x3 neighbourhood is all one kind. */
const isUniform = (expected: ReadonlyArray<{ kind: Kind }>, x: number, y: number): boolean => {
  const self = expected[y * width + x]!.kind;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (expected[(y + dy) * width + x + dx]!.kind !== self) {
        return false;
      }
    }
  }
  return true;
};

/** Pixels away from the frame's border whose 3x3 neighbourhood is one kind: `kind`, or any drawn kind. */
const interiorOf = (expected: ReadonlyArray<{ kind: Kind }>, kind?: Kind): number[] => {
  const pixels: number[] = [];
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const self = expected[y * width + x]!.kind;
      if (self !== 'none' && (kind === undefined || self === kind) && isUniform(expected, x, y)) {
        pixels.push(y * width + x);
      }
    }
  }
  return pixels;
};

const meanAndP99 = (values: number[]): { mean: number; p99: number } => {
  const sorted = values.toSorted((a, b) => a - b);
  return {
    mean: sorted.reduce((sum, value) => sum + value, 0) / sorted.length,
    p99: sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.99))]!,
  };
};

type Frame = { linear: Float32Array; ao: Float32Array };

type Stage = {
  renderer: WebGPURenderer;
  scene: Scene;
  floor: Mesh;
  errors: string[];
  /** The scene pass's linear beauty and Tau's GTAO over its depth and normal targets. */
  renderPass: (camera: Camera) => Promise<Frame>;
  /** A plain draw of the scene with the grid on z = 0, read back as RGBA8. */
  renderGrid: (camera: Camera) => Promise<Uint8Array<ArrayBuffer>>;
  dispose: () => void;
};

/** Tau's viewport preset on native WebGPU, offscreen, with the production MRT normal target and GTAO wiring. */
const createStage = async (): Promise<Stage> => {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const renderer = new WebGPURenderer({
    canvas,
    alpha: true,
    antialias: false,
    samples: 0,
    reversedDepthBuffer: true,
    stencil: true,
  });
  await renderer.init();
  installWebGpuDepthSampling(renderer as unknown as Parameters<typeof installWebGpuDepthSampling>[0]);
  installWebGpuStencilState(renderer as unknown as Parameters<typeof installWebGpuStencilState>[0]);
  const { device } = renderer.backend as any;
  const errors: string[] = [];
  device.addEventListener('uncapturederror', (event: any) => errors.push(String(event.error.message)));
  renderer.setPixelRatio(1);
  renderer.setSize(width, height, false);
  renderer.toneMapping = NoToneMapping;

  const scene = new Scene();
  scene.add(new AmbientLight(0xff_ff_ff, 0.6));
  const headlamp = new DirectionalLight(0xff_ff_ff, 2.5);
  scene.add(headlamp, headlamp.target);
  const floor = new Mesh(
    new BoxGeometry(0.08, 0.08, 0.004),
    new MeshStandardNodeMaterial({ color: new Color(0.5, 0.5, 0.55), roughness: 0.8 }),
  );
  floor.position.set(0, 0, -0.002);
  floor.updateMatrixWorld(true);
  scene.add(floor);

  const scenePass = pass(scene, undefined as unknown as Camera, { samples: 0 });
  scenePass.getTexture('normal').type = UnsignedByteType;
  scenePass.getTexture('normal').format = RGFormat;
  scenePass.setMRT(mrt({ output, normal: vec4((encodeAoNormal as any)(normalView), 0, 1) }));
  const scenePassDepth = scenePass.getTextureNode('depth') as any;
  const normalTexture = scenePass.getTextureNode('normal') as any;
  // As the native WebGPU branch of `post-processing-webgpu.tsx` wires it: one surface per texel, forward depth.
  const aoNormal = sample((uv: Node) => loadAoNormal(normalTexture, uv));
  const aoDepth = sample((uv: Node) => scenePassDepth.load(aoTexel(scenePassDepth, uv)).r.oneMinus());

  const floatTarget = (): RenderTarget => {
    const created = new RenderTarget(width, height, { type: FloatType, depthBuffer: false });
    created.texture.colorSpace = NoColorSpace;
    return created;
  };
  const linearTarget = floatTarget();
  const aoTarget = floatTarget();
  const gridTarget = new RenderTarget(width, height, {
    type: UnsignedByteType,
    depthBuffer: true,
    stencilBuffer: true,
  });
  gridTarget.texture.colorSpace = NoColorSpace;
  const linearPipeline = new RenderPipeline(renderer, scenePass.getTextureNode('output'));
  linearPipeline.outputColorTransform = false;
  const aoPipelines = new Map<Camera, RenderPipeline>();
  const aoPipelineFor = (camera: Camera): RenderPipeline => {
    let pipeline = aoPipelines.get(camera);
    if (!pipeline) {
      const adapter = createGtaoCameraAdapter(camera as any, true);
      const aoNode = gtao(aoDepth as any, aoNormal as any, adapter.camera as Camera);
      aoNode.resolutionScale = 1;
      aoNode.useTemporalFiltering = false;
      aoNode.samples.value = 16;
      // S-02's radius, 8 mm.
      aoNode.radius.value = 0.008;
      pipeline = new RenderPipeline(renderer, vec4(vec3(aoNode.getTextureNode().sample(screenUV).r), 1) as any);
      pipeline.outputColorTransform = false;
      aoPipelines.set(camera, pipeline);
    }
    return pipeline;
  };

  const grid = createInfiniteGridNodeMaterial({
    axes: 'xyz',
    color: new Color(0, 1, 0),
    lineOpacity: 1,
    smallSize: 0.002,
    smallThickness: 3,
    largeSize: 0.02,
    gridDistance: 1,
  });
  const gridMesh = new Mesh(new PlaneGeometry(1, 1), grid.material);
  gridMesh.frustumCulled = false;

  const aim = (camera: Camera): void => {
    // Each render is a node frame: the scene pass draws once per frame (see field-presenter.browser.test.ts).
    (renderer as any)._nodes.nodeFrame.update();
    camera.updateMatrixWorld(true);
    headlamp.position.copy(camera.getWorldPosition(new Vector3()));
    headlamp.target.position.set(0, 0, 0.004);
    headlamp.target.updateMatrixWorld(true);
    headlamp.updateMatrixWorld(true);
  };
  const read = async <T>(from: RenderTarget): Promise<T> =>
    (await renderer.readRenderTargetPixelsAsync(from, 0, 0, width, height)) as unknown as T;

  return {
    renderer,
    scene,
    floor,
    errors,
    async renderPass(camera) {
      aim(camera);
      scenePass.camera = camera;
      renderer.setRenderTarget(linearTarget);
      linearPipeline.render();
      const linear = await read<Float32Array>(linearTarget);
      aim(camera);
      renderer.setRenderTarget(aoTarget);
      aoPipelineFor(camera).render();
      const ao = await read<Float32Array>(aoTarget);
      renderer.setRenderTarget(null);
      return { linear, ao };
    },
    async renderGrid(camera) {
      aim(camera);
      scene.add(gridMesh);
      scene.background = new Color(0, 0, 0);
      renderer.setRenderTarget(gridTarget);
      renderer.render(scene, camera);
      renderer.setRenderTarget(null);
      scene.remove(gridMesh);
      scene.background = null;
      return read<Uint8Array<ArrayBuffer>>(gridTarget);
    },
    dispose() {
      for (const each of [linearTarget, aoTarget, gridTarget]) {
        each.dispose();
      }
      linearPipeline.dispose();
      for (const pipeline of aoPipelines.values()) {
        pipeline.dispose();
      }
      gridMesh.geometry.dispose();
      grid.material.dispose();
      renderer.dispose();
    },
  };
};

let stage: Stage;
let presenter: FieldPresenter;
let fieldGroup: Group;
let meshed: Mesh;

beforeAll(async () => {
  stage = await createStage();
  presenter = createFieldPresenter(ballProgram());
  fieldGroup = new Group();
  fieldGroup.scale.setScalar(0.001);
  fieldGroup.add(presenter.mesh);
  fieldGroup.updateMatrixWorld(true);
  presenter.setModuleToWorld(fieldGroup.matrixWorld);
  // The meshed reference: the same ball, 0.03 mm from the true sphere at its coarsest, in the same material.
  meshed = new Mesh(
    new SphereGeometry(radius / 1000, 512, 256),
    new MeshStandardNodeMaterial({ color: new Color(...ballColor), roughness: ballRoughness, metalness: 0 }),
  );
  meshed.position.set(0, 0, centreZ / 1000);
  meshed.updateMatrixWorld(true);
});

afterAll(() => {
  presenter.dispose();
  meshed.geometry.dispose();
  (meshed.material as NodeMaterial).dispose();
  stage.dispose();
});

/** Show either the field or its meshed reference. */
const show = (which: 'field' | 'mesh'): void => {
  stage.scene.remove(fieldGroup, meshed);
  stage.scene.add(which === 'field' ? fieldGroup : meshed);
};

describe.each([
  ['perspective', createPerspective],
  ['orthographic', createOrthographic],
] as const)('the field against its meshed reference (WP-14 harness), %s camera', (_name, createCamera) => {
  it('should shade like the mesh and give GTAO the same depth and normals', async () => {
    const camera = createCamera();
    stage.floor.visible = true;
    show('field');
    const field = await stage.renderPass(camera);
    show('mesh');
    const mesh = await stage.renderPass(camera);
    const expected = classify(camera);
    const ballPixels = interiorOf(expected, 'ball');
    const shading: number[] = [];
    for (const index of ballPixels) {
      for (let channel = 0; channel < 3; channel++) {
        shading.push(Math.abs(field.linear[index * 4 + channel]! - mesh.linear[index * 4 + channel]!));
      }
    }
    const drawnPixels = interiorOf(expected);
    const occlusion = drawnPixels.map((index) => Math.abs(field.ao[index * 4]! - mesh.ao[index * 4]!));
    // Negative control: GTAO darkens the crease on the floor around the ball, so the row compares real occlusion.
    const floorPixels = interiorOf(expected, 'plane');
    const darkest = Math.min(...floorPixels.map((index) => mesh.ao[index * 4]!));

    expect(stage.errors).toEqual([]);
    expect(ballPixels.length).toBeGreaterThan(2000);
    expect(drawnPixels.length).toBeGreaterThan(ballPixels.length);
    expect(darkest).toBeLessThan(0.8);
    // S-02: linear scene-pass beauty, mean 0.01 and p99 0.04; GTAO, mean 0.02 and p99 0.1.
    const shadingError = meanAndP99(shading);
    const occlusionError = meanAndP99(occlusion);
    expect(shadingError.mean).toBeLessThanOrEqual(0.01);
    expect(shadingError.p99).toBeLessThanOrEqual(0.04);
    expect(occlusionError.mean).toBeLessThanOrEqual(0.02);
    expect(occlusionError.p99).toBeLessThanOrEqual(0.1);
  });

  it('should hide the grid where the field is in front of its plane, and draw it where the plane is in front', async () => {
    const camera = createCamera();
    stage.floor.visible = false;
    stage.scene.remove(fieldGroup, meshed);
    const alone = await stage.renderGrid(camera);
    show('field');
    const field = await stage.renderGrid(camera);
    show('mesh');
    const mesh = await stage.renderGrid(camera);
    stage.floor.visible = true;
    const expected = classify(camera);
    const isGrid = (pixels: Uint8Array<ArrayBuffer>, index: number): boolean =>
      pixels[index * 4 + 1]! - pixels[index * 4]! > 64;

    const front = interiorOf(expected, 'ball');
    const behind = interiorOf(expected, 'under');
    const plane = interiorOf(expected, 'plane');
    const gridOverFront = front.filter((index) => isGrid(field, index)).length;
    const differing = [...front, ...behind, ...plane].filter(
      (index) => isGrid(field, index) !== isGrid(mesh, index),
    ).length;

    expect(stage.errors).toEqual([]);
    expect(front.length).toBeGreaterThan(2000);
    // Negative control: without the ball the grid draws lines across the pixels the ball covers.
    expect(front.filter((index) => isGrid(alone, index)).length).toBeGreaterThan(200);
    // The plane in front of the ball's lower half: the grid draws over the field there.
    expect(behind.length).toBeGreaterThan(100);
    expect(behind.filter((index) => isGrid(field, index)).length).toBeGreaterThan(50);
    // S-02: no grid pixel over the field where it is in front of the plane; the grid mask equals the mesh's.
    expect(gridOverFront).toBe(0);
    expect(differing).toBe(0);
  });
});

describe.each([
  ['perspective', createPerspective],
  ['orthographic', createOrthographic],
] as const)('the lights that read the surface point, %s camera', (_name, createCamera) => {
  /**
   * The ball's linear beauty with `light` in the scene, as the field and as its mesh, and without it as the mesh, under
   * `sky` more ambient light throughout.
   */
  const shade = async (light: Light, sky = 0): Promise<Record<'field' | 'mesh' | 'unlit', Float32Array>> => {
    const camera = createCamera();
    const ambient = new AmbientLight(0xff_ff_ff, sky);
    stage.floor.visible = false;
    stage.scene.add(ambient);
    try {
      show('mesh');
      const { linear: unlit } = await stage.renderPass(camera);
      stage.scene.add(light);
      light.updateMatrixWorld(true);
      const { linear: mesh } = await stage.renderPass(camera);
      show('field');
      const { linear: field } = await stage.renderPass(camera);
      return { field, mesh, unlit };
    } finally {
      stage.scene.remove(light, ambient);
      stage.floor.visible = true;
    }
  };

  /** Per-channel differences over the ball, upper and lower half. */
  const differences = (camera: Camera, a: Float32Array, b: Float32Array): number[] => {
    const expected = classify(camera);
    return [...interiorOf(expected, 'ball'), ...interiorOf(expected, 'under')].flatMap((index) =>
      [0, 1, 2].map((channel) => Math.abs(a[index * 4 + channel]! - b[index * 4 + channel]!)),
    );
  };

  it('should darken the field near the ground where it darkens the mesh, not where the bounds box meets the ground', async () => {
    registerGroundOcclusion(stage.renderer);
    const occlusion = new GroundOcclusionLight();
    // The ground touches the ball's lowest point; the bounds box around the ball reaches 2 mm below it.
    occlusion.floor.value = (centreZ - radius) / 1000;
    occlusion.falloff.value = 0.006;
    occlusion.strength.value = 0.9;
    // It dims indirect light alone, so there is enough of that to compare.
    const { field, mesh, unlit } = await shade(occlusion, 0.6);
    const error = meanAndP99(differences(createCamera(), field, mesh));

    expect(stage.errors).toEqual([]);
    // Negative control: the occlusion darkens the mesh, so the row compares real shading.
    expect(meanAndP99(differences(createCamera(), mesh, unlit)).p99).toBeGreaterThan(0.05);
    expect(error.mean).toBeLessThanOrEqual(0.002);
    expect(error.p99).toBeLessThanOrEqual(0.01);
  });

  it('should light and shade the field from the key light as it does the mesh', async () => {
    const key = new KeyLight('coarse');
    const basis = groundBasis('z');
    // A post beside the ball, towards the key, shades part of it: it is baked, and never drawn.
    const ball = new Mesh(new SphereGeometry(radius / 1000, 96, 64));
    ball.position.set(0, 0, centreZ / 1000);
    const post = new Mesh(new BoxGeometry(0.004, 0.004, 0.05));
    const [across, along] = keyLightDirection;
    post.position.set(across * 0.016, along * 0.016, 0.015);
    const model = new Group().add(ball, post);
    model.updateMatrixWorld(true);
    const caster = mergeGroundCasters(collectGroundCasters(model));
    const frame = resolveGroundFrame({
      bounds: groundCasterBounds(caster),
      basis,
      originLevel: 0,
      tier: 'coarse',
      hasKey: true,
    })!;
    try {
      key.aim(basis);
      key.bake(stage.renderer, { surfaces: { meshes: caster }, frame, basis });
      key.apply(createCamera(), 1);
      key.showShadow(false);
      const open = await shade(key.light);
      key.showShadow(true);
      const { field, mesh } = await shade(key.light);
      const camera = createCamera();

      expect(stage.errors).toEqual([]);
      // Negative controls: the key lights the mesh, and the post's shadow falls on it.
      expect(meanAndP99(differences(camera, open.mesh, open.unlit)).p99).toBeGreaterThan(0.05);
      expect(meanAndP99(differences(camera, mesh, open.mesh)).p99).toBeGreaterThan(0.05);
      expect(meanAndP99(differences(camera, open.field, open.mesh)).mean).toBeLessThanOrEqual(0.002);
      expect(meanAndP99(differences(camera, field, mesh)).mean).toBeLessThanOrEqual(0.004);
    } finally {
      key.dispose();
    }
  });

  it('should shade the field with its own shadow as its mesh shades itself, under an overhang and on what it stands on', async () => {
    // A mushroom: the cap overhangs the stem, which a caster of one span per floor cell fills in down to the plate.
    const program = createFieldProgram({
      code: `fn m_field(p: vec3f) -> f32 {
  let cap = length(p - vec3f(0.0, 0.0, 13.0)) - 7.0;
  let stem = max(length(p.xy) - 2.5, abs(p.z - 7.0) - 6.0);
  let q = abs(p - vec3f(0.0, 0.0, 1.0)) - vec3f(11.0, 11.0, 1.0);
  return min(min(cap, stem), max(q.x, max(q.y, q.z)));
}`,
      entries: { field: 'm_field' },
      uniforms: [],
      bounds: { min: [-12, -12, -1], max: [12, 12, 21] },
      part: { id: 'mushroom', name: 'Mushroom' },
    });
    const mushroom = createFieldPresenter(program);
    const drawn = new Group().add(mushroom.mesh);
    drawn.scale.setScalar(0.001);
    drawn.updateMatrixWorld(true);
    mushroom.setModuleToWorld(drawn.matrixWorld);
    const material = new MeshStandardNodeMaterial({ color: new Color(0.6, 0.6, 0.6), roughness: 0.8 });
    const cap = new Mesh(new SphereGeometry(0.007, 256, 128), material);
    cap.position.z = 0.013;
    const stem = new Mesh(new CylinderGeometry(0.0025, 0.0025, 0.012, 256), material);
    stem.rotation.x = Math.PI / 2;
    stem.position.z = 0.007;
    const plate = new Mesh(new BoxGeometry(0.022, 0.022, 0.002), material);
    plate.position.z = 0.001;
    const reference = new Group().add(cap, stem, plate);
    reference.updateMatrixWorld(true);

    const basis = groundBasis('z');
    const meshes = mergeGroundCasters([cap, stem, plate]);
    const none = mergeGroundCasters([]);
    const standIn = (await mushroom.ground.trace(stage.renderer, basis))!;
    const frame = resolveGroundFrame({
      bounds: groundCasterBounds(meshes),
      basis,
      originLevel: 0,
      tier: 'coarse',
      hasKey: true,
    })!;
    const key = new KeyLight('coarse');
    key.initialize(stage.renderer);
    const camera = createCamera();
    /** The beauty of `object` under the key, with the shadow of `surfaces` or without one. */
    const render = async (object: Group, surfaces: KeyLightSurfaces | undefined): Promise<Float32Array> => {
      if (surfaces) {
        key.bake(stage.renderer, { surfaces, frame, basis });
      }
      key.showShadow(surfaces !== undefined);
      stage.scene.add(object);
      const { linear } = await stage.renderPass(camera);
      stage.scene.remove(object);
      return linear;
    };
    stage.floor.visible = false;
    stage.scene.remove(fieldGroup, meshed);
    stage.scene.add(key.light);
    try {
      key.aim(basis);
      key.apply(camera, 1);
      const openMesh = await render(reference, undefined);
      const openField = await render(drawn, undefined);
      const shadedMesh = await render(reference, { meshes });
      const shadedField = await render(drawn, { meshes: none, fields: [mushroom.ground] });
      const shadedByStandIn = await render(drawn, { meshes: { ...standIn, isDrawnSurface: true } });
      // The pixels both draw alike without a shadow: neither background nor silhouette.
      const pixels = Array.from({ length: width * height }, (_, index) => index).filter(
        (index) => openMesh[index * 4]! > 0.05 && Math.abs(openMesh[index * 4]! - openField[index * 4]!) < 0.01,
      );
      const against = (image: Float32Array): number[] =>
        pixels.map((index) => Math.abs(image[index * 4]! - shadedMesh[index * 4]!));
      const own = against(shadedField);
      const isWrong = (difference: number): boolean => difference > 0.05;

      expect(stage.errors).toEqual([]);
      expect(pixels.length).toBeGreaterThan(2500);
      expect(against(openField).filter((each) => isWrong(each)).length).toBeGreaterThan(pixels.length * 0.1);
      // Negative control: the floor's coarse caster shades the model falsely, so the row sees that failure.
      expect(against(shadedByStandIn).filter((each) => isWrong(each)).length).toBeGreaterThan(pixels.length * 0.05);
      // The two materials alone differ by 0.0036 on average.
      expect(meanAndP99(own).mean).toBeLessThanOrEqual(0.005);
      expect(own.filter((each) => isWrong(each)).length).toBeLessThan(pixels.length * 0.005);
    } finally {
      stage.scene.remove(key.light);
      stage.floor.visible = true;
      key.dispose();
      mushroom.dispose();
      material.dispose();
      for (const { geometry } of [cap, stem, plate]) {
        geometry.dispose();
      }
    }
  });

  it('should light the field from a nearby point light as it lights the mesh', async () => {
    const lamp = new PointLight(0xff_ff_ff, 0.004, 0, 2);
    lamp.position.set(0.012, -0.018, 0.014);
    const { field, mesh, unlit } = await shade(lamp);
    const error = meanAndP99(differences(createCamera(), field, mesh));

    expect(stage.errors).toEqual([]);
    expect(meanAndP99(differences(createCamera(), mesh, unlit)).p99).toBeGreaterThan(0.05);
    expect(error.mean).toBeLessThanOrEqual(0.002);
    expect(error.p99).toBeLessThanOrEqual(0.01);
  });
});
