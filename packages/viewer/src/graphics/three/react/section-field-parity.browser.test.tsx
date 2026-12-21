/**
 * Section caps of a WGSL field against a glTF of the same shape, through the viewer's own clip, source collection and
 * caps on WebGPU: the same cut must give the same picture whichever way the model is presented.
 */
import * as React from 'react';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { act } from '@testing-library/react';
import { advance, createRoot, extend, useFrame } from '@react-three/fiber';
import { createFieldProgram } from '@taucad/field-core';
import type { FieldProgram } from '@taucad/field-core';
import * as THREE from 'three';
import { MeshStandardNodeMaterial, WebGPURenderer } from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { GeometryComponentManifest } from '@taucad/types';
import { resolveSectionPieces } from '#graphics/section-cuts.js';
import type { SectionCut } from '#graphics/section-cuts.js';
import { createFieldPresenter } from '#graphics/three/materials/field-presenter.node.js';
import type { FieldPresenter } from '#graphics/three/materials/field-presenter.node.js';
import { SectionClippingGroup, useSectionClip } from '#graphics/three/react/section-clipping-group.jsx';
import { SectionContourFills } from '#graphics/three/react/section-contour-fill.jsx';
import { ThreeGraphicsBackendProvider } from '#graphics/three/three-graphics-backend-context.jsx';
import { setSectionFieldCap } from '#graphics/three/utils/section-field-caps.js';
import { registerGltfSectionSurfaceSources } from '#graphics/three/utils/section-surface-topology.js';
import { createSectionViewSafeSnapshotStore } from '#graphics/three/utils/section-view-safe-snapshot.js';
import { installWebGpuDepthSampling } from '#graphics/three/webgpu-depth-sampling.js';
import { installWebGpuStencilState } from '#graphics/three/webgpu-stencil-state.js';
import type * as ViewerEnvironmentModule from '#environment/viewer-environment.jsx';

vi.mock('#environment/viewer-environment.jsx', async (importOriginal) => {
  const actual = await importOriginal<typeof ViewerEnvironmentModule>();
  return {
    ...actual,
    useViewerEnvironment: () => ({ ...actual.defaultViewerEnvironment, colorScheme: 'light' }),
    useViewerFeature: () => true,
  };
});

vi.mock('#hooks/use-graphics.jsx', () => ({
  useGraphicsSelector: () => undefined,
  useModelInteractionRef: () => ({ getSnapshot: () => ({ context: { unitsById: {} } }) }),
  useModelInteractionSelector: () => undefined,
}));

// A row of RGBA8 texels must be a multiple of 256 bytes for an unpadded WebGPU readback: 64 texels.
const width = 256;
const height = 192;
const background = 0xff_ff_ff;
/** Tau's default field colour, linear. */
const defaultGrey = 0.6;

type Shape = Readonly<{ name: string; field: string; geometry: () => THREE.BufferGeometry }>;

const ball = (radius: number, x = 0): THREE.BufferGeometry =>
  new THREE.SphereGeometry(radius, 64, 48).translate(x, 0, 0);
/** A ball whose surface faces inward: the wall of a cavity. */
const cavity = (radius: number): THREE.BufferGeometry => {
  const geometry = ball(radius);
  geometry.setIndex([...geometry.getIndex()!.array].toReversed());
  return geometry;
};

/** Millimetres, in bounds four times the solid, as the starter template's slider range declares them. */
const shapes: readonly Shape[] = [
  { name: 'ball', field: 'length(p) - 10.0', geometry: () => ball(10) },
  {
    name: 'hollow ball',
    field: 'max(length(p) - 10.0, 6.0 - length(p))',
    geometry: () => mergeGeometries([ball(10), cavity(6)]),
  },
  {
    name: 'pair of balls',
    field: 'min(length(p - vec3f(-8.0, 0.0, 0.0)) - 6.0, length(p - vec3f(8.0, 0.0, 0.0)) - 6.0)',
    geometry: () => mergeGeometries([ball(6, -8), ball(6, 8)]),
  },
];

const plane = (
  id: string,
  cut: Readonly<{ plane: 'xy' | 'xz' | 'yz'; offset: number; isFlipped: boolean }>,
): SectionCut => ({
  id,
  kind: 'plane',
  ...cut,
});

// Offsets in metres; every cut removes the side the camera is on.
const cutLists: ReadonlyArray<readonly [name: string, cuts: readonly SectionCut[]]> = [
  ['through the middle', [plane('a', { plane: 'xz', offset: 0, isFlipped: true })]],
  ['off centre', [plane('a', { plane: 'yz', offset: 0.004, isFlipped: false })]],
  [
    'on two planes',
    [
      plane('a', { plane: 'xz', offset: -0.002, isFlipped: true }),
      plane('b', { plane: 'xy', offset: 0.003, isFlipped: false }),
    ],
  ],
  ['inside the bounds but clear of the solid', [plane('a', { plane: 'xz', offset: -0.02, isFlipped: true })]],
];

const programOf = ({ field }: Shape): FieldProgram =>
  createFieldProgram({
    code: `fn m_field(p: vec3f) -> f32 { return ${field}; }`,
    entries: { field: 'm_field' },
    uniforms: [],
    bounds: { min: [-40, -40, -40], max: [40, 40, 40] },
    distance: { quality: 'bound', stepScale: 1 },
    part: { id: 'part', name: 'Part' },
  });

const manifest: GeometryComponentManifest = {
  schemaVersion: 1,
  rootId: 'root',
  nodeOrder: [],
  nodesById: {},
  capabilities: {
    canHide: true,
    canIsolate: true,
    canFocus: true,
    canAdjustOpacity: true,
    hasDrawings: false,
    hasPreciseTopology: true,
    exports: [],
  },
};

let renderer: WebGPURenderer;
const errors: string[] = [];

/** Draws the scene as the canvas's own pass does, before the caps. */
function ScenePass(): undefined {
  useFrame(({ gl, scene, camera }) => {
    gl.render(scene, camera);
  }, 1);
  return undefined;
}

/** Places a field as `FieldMesh` does: its section from the viewer's clip, its matrix from its group. */
function PresentedField({ presenter }: Readonly<{ presenter: FieldPresenter }>): React.JSX.Element {
  const clip = useSectionClip();
  useFrame(() => {
    presenter.writeSection(clip);
    presenter.mesh.parent!.updateWorldMatrix(true, false);
    presenter.setModuleToWorld(presenter.mesh.parent!.matrixWorld);
  });
  return <primitive object={presenter.mesh} />;
}

const drawCut = async (model: React.ReactNode, cuts: readonly SectionCut[]): Promise<Uint8Array<ArrayBuffer>> => {
  const canvas = document.createElement('canvas');
  const root = createRoot(canvas);
  const camera = new THREE.PerspectiveCamera(32, width / height, 0.001, 10);
  camera.up.set(0, 0, 1);
  camera.position.set(0.05, -0.08, 0.04);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  await act(async () => {
    await root.configure({
      camera,
      frameloop: 'never',
      gl: renderer,
      dpr: 1,
      size: { height, left: 0, top: 0, width },
    });
  });
  const cutSet = { cuts, pieces: resolveSectionPieces(cuts) };
  const innerRef = React.createRef<THREE.Group>();
  const snapshotRef = { current: createSectionViewSafeSnapshotStore() };
  let scene: THREE.Scene | undefined;
  await act(async () => {
    const store = root.render(
      <ThreeGraphicsBackendProvider value='webgpu'>
        <color attach='background' args={[background]} />
        <hemisphereLight intensity={2} />
        <SectionClippingGroup innerRef={innerRef} pieces={cutSet.pieces}>
          <group ref={innerRef} scale={0.001}>
            {model}
          </group>
        </SectionClippingGroup>
        <ScenePass />
        <SectionContourFills
          enabled
          cutSet={cutSet}
          innerRef={innerRef}
          snapshotRef={snapshotRef}
          stripeFrequency={0.002}
          onCommit={() => undefined}
        />
      </ThreeGraphicsBackendProvider>,
    );
    scene = store.getState().scene;
  });
  const target = new THREE.RenderTarget(width, height, { depthBuffer: true, stencilBuffer: true });
  const capsRoot = scene!
    .getObjectByProperty('type', 'Scene')!
    .children.find((child) => child.userData['isSectionViewHelper'])!;
  const frame = (): void => {
    renderer.setRenderTarget(target);
    advance(performance.now());
    renderer.setRenderTarget(null);
  };
  frame();
  // The glTF's closure census may still run; its cap is exact once it lands.
  await vi.waitFor(() => {
    frame();
    expect(capsRoot.userData['sectionCapCompleteness']).toMatchObject({ pendingSourceCount: 0, perLoopSourceCount: 0 });
  });
  frame();
  const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height);
  await act(async () => {
    root.unmount();
  });
  target.dispose();
  return new Uint8Array(pixels.buffer as ArrayBuffer);
};

const drawField = async (shape: Shape, cuts: readonly SectionCut[]): Promise<Uint8Array<ArrayBuffer>> => {
  const presenter = createFieldPresenter(programOf(shape), { sceneCap: false });
  setSectionFieldCap(presenter.mesh, { cap: presenter.sectionCap, owner: { unitId: 'unit', componentId: 'part' } });
  try {
    return await drawCut(<PresentedField presenter={presenter} />, cuts);
  } finally {
    setSectionFieldCap(presenter.mesh, undefined);
    presenter.dispose();
  }
};

const drawGltf = async (shape: Shape, cuts: readonly SectionCut[]): Promise<Uint8Array<ArrayBuffer>> => {
  const material = new MeshStandardNodeMaterial({ roughness: 0.5, metalness: 0 });
  material.color.setRGB(defaultGrey, defaultGrey, defaultGrey);
  const gltf = new THREE.Group();
  gltf.add(new THREE.Mesh(shape.geometry(), material));
  await registerGltfSectionSurfaceSources({
    scene: gltf,
    manifest,
    unitId: 'unit',
    parser: { json: {}, associations: new Map(), getDependency: async () => undefined },
  });
  return drawCut(<primitive object={gltf} />, cuts);
};

const isBackground = (pixels: Uint8Array<ArrayBuffer>, index: number): boolean =>
  pixels[index]! > 250 && pixels[index + 1]! > 250 && pixels[index + 2]! > 250;

/**
 * How many pixels of `picture` show a colour that `other` shows nowhere within two pixels. A mesh's outline runs along
 * its surface beside the cap and a field's along the inside of its cap, so the two lines lie a line width apart.
 */
const countUnmatched = (picture: Uint8Array<ArrayBuffer>, other: Uint8Array<ArrayBuffer>): number => {
  const reach = 2;
  const isMatched = (x: number, y: number): boolean => {
    const index = (y * width + x) * 4;
    for (let row = Math.max(y - reach, 0); row <= Math.min(y + reach, height - 1); row++) {
      for (let column = Math.max(x - reach, 0); column <= Math.min(x + reach, width - 1); column++) {
        const candidate = (row * width + column) * 4;
        if ([0, 1, 2].every((channel) => Math.abs(picture[index + channel]! - other[candidate + channel]!) <= 24)) {
          return true;
        }
      }
    }
    return false;
  };
  let unmatched = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      unmatched += isMatched(x, y) ? 0 : 1;
    }
  }
  return unmatched;
};

describe('section caps of a field and of a glTF of the same shape', () => {
  beforeAll(async () => {
    extend({ Group: THREE.Group, Color: THREE.Color, HemisphereLight: THREE.HemisphereLight });
    renderer = new WebGPURenderer({
      canvas: document.createElement('canvas'),
      antialias: false,
      samples: 0,
      reversedDepthBuffer: true,
      stencil: true,
    });
    await renderer.init();
    installWebGpuDepthSampling(renderer as unknown as Parameters<typeof installWebGpuDepthSampling>[0]);
    installWebGpuStencilState(renderer as unknown as Parameters<typeof installWebGpuStencilState>[0]);
    const { device } = renderer.backend as unknown as { device: EventTarget };
    device.addEventListener('uncapturederror', (event) => {
      errors.push((event as Event & { error: { message: string } }).error.message);
    });
  });

  afterAll(() => {
    renderer.dispose();
  });

  describe.each(shapes)('$name', (shape) => {
    it.each(cutLists)('should match when cut %s', async (_name, cuts) => {
      const field = await drawField(shape, cuts);
      const gltf = await drawGltf(shape, cuts);
      let drawn = 0;
      for (let index = 0; index < gltf.length; index += 4) {
        drawn += isBackground(gltf, index) ? 0 : 1;
      }
      expect(errors).toEqual([]);
      expect(drawn).toBeGreaterThan(1000);
      expect(countUnmatched(field, gltf) / drawn).toBeLessThan(0.01);
      // The mesh outline's soft outer edge, over the background, is the one thing a field's line does not have.
      expect(countUnmatched(gltf, field) / drawn).toBeLessThan(0.04);
    });
  });
});
