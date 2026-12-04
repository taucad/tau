import { afterEach, describe, expect, inject, it } from 'vitest';
import { commands } from 'vitest/browser';
import {
  BufferAttribute,
  BufferGeometry,
  Group,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  Vector2,
  Vector3,
} from 'three';
import type { Object3D } from 'three';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import type { RendererInstance } from '#graphics/three/renderer.js';
import { createRenderer } from '#graphics/three/renderer.js';
import { applyFatLineSegments, setGltfFatLineEmphasis } from '#graphics/three/materials/gltf-edges.js';
import { applyGltfSurfaceDepthBias } from '#graphics/three/materials/gltf-surface-depth-bias.js';
import { createPinResources, stemLength } from '#graphics/three/react/comment-pin-meshes.js';
import {
  captureRendererOutput,
  disposeRendererOutput,
  installRendererOutput,
} from '@taucad/runtime-testing/browser/three-renderer-output';

const width = 160;
const height = 160;

const renderers: RendererInstance[] = [];
afterEach(async () => {
  for (const renderer of renderers.splice(0)) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- each renderer drains its owned output before teardown.
      await disposeRendererOutput(renderer);
    } finally {
      renderer.dispose();
    }
  }
});

const webGpuProfile = inject('webGpuProfile');

/** An edge along X on the surface, behind the pin's stem as the camera sees it, emphasised as on hover. */
const createEmphasisedEdge = (backend: 'webgl' | 'webgpu', y: number): Object3D => {
  const root = new Group();
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array([-60, y, 0, 60, y, 0]), 3));
  root.add(new LineSegments(geometry, new LineBasicMaterial()));
  applyFatLineSegments({ scene: root } as unknown as GLTF, { backend, resolution: new Vector2(width, height) });
  root.traverse((object) => {
    if (object.type === 'LineSegments2') {
      setGltfFatLineEmphasis(object, 'hover');
    }
  });
  return root;
};

const writeEvidence = async (pixels: Uint8ClampedArray, name: string): Promise<void> => {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(pixels), width), 0, 0);
  const data = canvas.toDataURL('image/png').split(',')[1]!;
  await commands.writeFile(`../../out/test-results/gltf-batches-browser/comment-pin/${name}.png`, data, {
    encoding: 'base64',
  });
};

describe.each(['webgl', 'webgpu'] as const)('comment pin over emphasised edges on %s', (backend) => {
  it('should draw the stem in front of a hovered edge that crosses it', async () => {
    const renderer = await createRenderer('viewport', backend, document.createElement('canvas'));
    renderers.push(renderer);
    renderer.setPixelRatio(1);
    renderer.setSize(width, height);
    renderer.setClearColor(0xff_ff_ff, 1);
    installRendererOutput(renderer, webGpuProfile);

    // One world unit per pixel, looking down onto the surface at 45°: the stem stands toward the camera and
    // projects onto the centre column, and an edge at y = stemLength / 2 crosses it halfway up, farther away.
    const camera = new OrthographicCamera(-width / 2, width / 2, height / 2, -height / 2, 1, 1000);
    camera.up.set(0, 0, 1);
    camera.position.set(0, -200, 200);
    camera.lookAt(new Vector3(0, 0, 0));
    camera.updateMatrixWorld();

    const surfaceMaterial = new MeshBasicMaterial({ color: 0xb8_b4_a0 });
    applyGltfSurfaceDepthBias(surfaceMaterial, backend);
    const surface = new Mesh(new PlaneGeometry(400, 400), surfaceMaterial);
    const resources = createPinResources(1);
    const pin = new Group();
    pin.rotation.x = Math.PI / 2;
    for (const part of resources.parts) {
      const mesh = new Mesh(part.geometry, part.material);
      mesh.position.y = part.y;
      mesh.renderOrder = part.renderOrder;
      pin.add(mesh);
    }
    const crossing = stemLength / 2;
    const scene = new Scene();
    scene.add(surface, createEmphasisedEdge(backend, crossing), pin);
    scene.updateMatrixWorld();

    renderer.render(scene, camera);
    const pixels = await captureRendererOutput(renderer);
    await writeEvidence(pixels, backend);

    const at = new Vector3(0, crossing, 0).project(camera);
    const x = Math.round(((at.x + 1) / 2) * width - 0.5);
    const y = Math.round(((1 - at.y) / 2) * height - 0.5);
    const pixelAt = (column: number, row: number): number[] => [
      ...pixels.subarray((row * width + column) * 4, (row * width + column) * 4 + 3),
    ];
    // Away from the stem, the edge is drawn: the scene really has a hovered edge on that row.
    const [edgeRed, edgeGreen, edgeBlue] = pixelAt(x + 30, y);
    expect(
      edgeRed! > 180 && edgeGreen! > 150 && edgeBlue! < 120,
      `edge ${[edgeRed, edgeGreen, edgeBlue].join(',')}`,
    ).toBe(true);
    // On the stem, the ink wins: magenta, not the edge's yellow.
    const [red, green, blue] = pixelAt(x, y);
    expect(red! > 150 && green! < 110 && blue! > 100, `stem ${[red, green, blue].join(',')}`).toBe(true);

    resources.dispose();
  });
});
