import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { isSectionRemoved, resolveSectionPieces } from '#graphics/section-cuts.js';
import type { SectionCut } from '#graphics/section-cuts.js';
import * as bvhCache from '#graphics/three/utils/bvh-cache.js';
import { raycastFirstVisibleMeshHit } from '#graphics/three/utils/bvh-raycast.js';
import type { RaycastClipState } from '#graphics/three/utils/bvh-raycast.js';

function createTriangleMesh(z: number): THREE.Mesh {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, z, 1, -1, z, 0, 1, z]), 3));
  return new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
}

/** One triangle per corner list, double-sided. */
function createTrianglesMesh(triangles: ReadonlyArray<readonly number[]>): THREE.Mesh {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(triangles.flat()), 3));
  return new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
}

/** The clip of `cuts`, with metres as render units. */
const clipOf = (...cuts: SectionCut[]): RaycastClipState => ({ enabled: true, pieces: resolveSectionPieces(cuts) });

/** Removes everything above z = -1.5. */
const aboveMinusOnePointFive: SectionCut = { id: 'xy', kind: 'plane', plane: 'xy', offset: -1.5, isFlipped: false };

/** The pick's hit; these geometries are under the synchronous threshold, so a pick is never pending. */
const firstVisibleHit = (options: Parameters<typeof raycastFirstVisibleMeshHit>[0]) => {
  const pick = raycastFirstVisibleMeshHit(options);
  expect(pick.pending).toBe(false);
  return pick.hit;
};

function createDoubleTriangleMesh(): THREE.Mesh {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    'position',
    new THREE.BufferAttribute(new Float32Array([-1, -1, -1, 1, -1, -1, 0, 1, -1, -1, -1, -2, 1, -1, -2, 0, 1, -2]), 3),
  );
  return new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
}

describe('raycastFirstVisibleMeshHit', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should reject missed mesh bounds before constructing any BVH', () => {
    const build = vi.spyOn(bvhCache, 'getBvh');
    const meshes = Array.from({ length: 20 }, (_, index) => {
      const mesh = createTriangleMesh(-1);
      mesh.position.x = 10 + index * 3;
      return mesh;
    });
    const raycaster = new THREE.Raycaster(new THREE.Vector3(), new THREE.Vector3(0, 0, -1));

    expect(firstVisibleHit({ raycaster, meshes })).toBeUndefined();
    expect(build).not.toHaveBeenCalled();
  });

  it('should test bounds again once the owner clears them after missed vertices move into the ray', () => {
    const build = vi.spyOn(bvhCache, 'getBvh');
    const mesh = createTriangleMesh(-1);
    mesh.geometry.translate(10, 0, 0);
    const raycaster = new THREE.Raycaster(new THREE.Vector3(), new THREE.Vector3(0, 0, -1));
    expect(firstVisibleHit({ raycaster, meshes: [mesh] })).toBeUndefined();
    expect(build).not.toHaveBeenCalled();

    const position = mesh.geometry.getAttribute('position');
    for (let index = 0; index < position.count; index++) {
      position.setX(index, position.getX(index) - 10);
    }
    position.needsUpdate = true;
    // The owner of an edit replaces or clears the bounds with the positions, as the in-place update does.
    mesh.geometry.boundingBox = null;

    expect(firstVisibleHit({ raycaster, meshes: [mesh] })?.distance).toBeCloseTo(1);
    expect(build).toHaveBeenCalledTimes(1);
  });

  it('should never answer with a fat edge line, whose instanced template is no surface', () => {
    // A model's edges are drawn as fat lines: meshes whose position attribute is a unit quad template at local z = 0,
    // widened per segment in the shader. The surface below the line is what the ray meets.
    const surface = createTriangleMesh(-5);
    const edges = new THREE.EdgesGeometry(new THREE.BoxGeometry(2, 2, 2).translate(0, 0, -6));
    const fatLine = new LineSegments2(new LineSegmentsGeometry().fromEdgesGeometry(edges), new LineMaterial());
    const raycaster = new THREE.Raycaster(new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, -1));

    const hit = firstVisibleHit({ raycaster, meshes: [fatLine, surface] });

    expect(hit?.object).toBe(surface);
    expect(hit?.distance).toBeCloseTo(6);
  });

  it('should test bounds in local space under translated, rotated and nonuniformly scaled parents', () => {
    const parent = new THREE.Group();
    parent.position.set(3, 2, -5);
    parent.rotation.set(0.3, Math.PI / 3, 0.1);
    parent.scale.set(2, 0.5, 3);
    const mesh = createTriangleMesh(-1);
    parent.add(mesh);
    parent.updateWorldMatrix(true, true);
    const origin = parent.localToWorld(new THREE.Vector3());
    const target = parent.localToWorld(new THREE.Vector3(0, 0, -1));
    const direction = target.clone().sub(origin).normalize();
    const raycaster = new THREE.Raycaster(origin, direction);

    const hit = firstVisibleHit({ raycaster, meshes: [mesh] });
    expect(hit?.object).toBe(mesh);
    expect(hit?.distance).toBeCloseTo(3);
    expect(hit?.point.distanceTo(target)).toBeCloseTo(0);
  });

  it('should refresh both bounds and BVH when the position attribute is replaced at the same version', () => {
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 8), new THREE.MeshBasicMaterial());
    mesh.position.z = -2;
    const raycaster = new THREE.Raycaster(new THREE.Vector3(), new THREE.Vector3(0, 0, -1));
    expect(firstVisibleHit({ raycaster, meshes: [mesh] })?.distance).toBeCloseTo(1);

    const position = mesh.geometry.getAttribute('position').clone();
    for (let index = 0; index < position.count; index++) {
      position.setX(index, position.getX(index) + 10);
    }
    mesh.geometry.setAttribute('position', position);
    mesh.geometry.boundingBox = null;
    raycaster.ray.origin.x = 10;

    expect(firstVisibleHit({ raycaster, meshes: [mesh] })?.distance).toBeCloseTo(1);
  });

  it.each(['version', 'replacement'] as const)('should refresh the BVH after an index %s change', (change) => {
    const mesh = createTriangleMesh(-1);
    const positions = new Float32Array(32 * 9);
    for (let index = 0; index < 32; index++) {
      const x = index < 16 ? index * 4 : 100 + (index - 16) * 4;
      const z = index < 16 ? -1 : -2;
      positions.set([x - 1, -1, z, x + 1, -1, z, x, 1, z], index * 9);
    }
    mesh.geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const indices = new THREE.Uint16BufferAttribute(
      Array.from({ length: 48 }, (_, index) => index),
      1,
    );
    mesh.geometry.setIndex(indices);
    const raycaster = new THREE.Raycaster(new THREE.Vector3(), new THREE.Vector3(0, 0, -1));
    expect(firstVisibleHit({ raycaster, meshes: [mesh] })?.distance).toBeCloseTo(1);

    const replacementIndices = Array.from({ length: 48 }, (_, index) => index + 48);
    if (change === 'replacement') {
      mesh.geometry.setIndex(new THREE.Uint16BufferAttribute(replacementIndices, 1));
    } else {
      indices.set(replacementIndices);
      indices.needsUpdate = true;
    }
    raycaster.ray.origin.x = 100;

    expect(firstVisibleHit({ raycaster, meshes: [mesh] })?.distance).toBeCloseTo(2);
  });

  it('should return the closest visible mesh hit in world distance order', () => {
    const nearMesh = createTriangleMesh(-1);
    const farMesh = createTriangleMesh(-2);
    const raycaster = new THREE.Raycaster();
    raycaster.ray.set(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -1));

    const hit = firstVisibleHit({
      raycaster,
      meshes: [farMesh, nearMesh],
    });

    expect(hit?.object).toBe(nearMesh);
    expect(hit?.distance).toBeCloseTo(1);
  });

  it('should skip hidden meshes', () => {
    const nearMesh = createTriangleMesh(-1);
    nearMesh.visible = false;
    const farMesh = createTriangleMesh(-2);
    const raycaster = new THREE.Raycaster();
    raycaster.ray.set(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -1));

    const hit = firstVisibleHit({
      raycaster,
      meshes: [nearMesh, farMesh],
    });

    expect(hit?.object).toBe(farMesh);
    expect(hit?.distance).toBeCloseTo(2);
  });

  it('should skip meshes outside the raycaster layers', () => {
    const nearMesh = createTriangleMesh(-1);
    nearMesh.layers.set(1);
    const farMesh = createTriangleMesh(-2);
    const raycaster = new THREE.Raycaster();
    raycaster.ray.set(new THREE.Vector3(), new THREE.Vector3(0, 0, -1));

    expect(firstVisibleHit({ raycaster, meshes: [nearMesh, farMesh] })?.object).toBe(farMesh);

    raycaster.layers.enable(1);
    expect(firstVisibleHit({ raycaster, meshes: [nearMesh, farMesh] })?.object).toBe(nearMesh);
  });

  it('should skip clipped front hits and return the nearest visible hit behind them', () => {
    const mesh = createDoubleTriangleMesh();
    const raycaster = new THREE.Raycaster();
    raycaster.ray.set(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -1));

    const hit = firstVisibleHit({
      raycaster,
      meshes: [mesh],
      clipping: clipOf(aboveMinusOnePointFive),
    });

    expect(hit?.object).toBe(mesh);
    expect(hit?.distance).toBeCloseTo(2);
    expect(hit?.point.z).toBeCloseTo(-2);
  });

  it('should preserve first-hit behavior when clipping is disabled', () => {
    const mesh = createDoubleTriangleMesh();
    const raycaster = new THREE.Raycaster();
    raycaster.ray.set(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -1));

    const hit = firstVisibleHit({
      raycaster,
      meshes: [mesh],
      clipping: { ...clipOf(aboveMinusOnePointFive), enabled: false },
    });

    expect(hit?.object).toBe(mesh);
    expect(hit?.distance).toBeCloseTo(1);
    expect(hit?.point.z).toBeCloseTo(-1);
  });

  it('should find the nearest visible hit after more than 1024 unsorted intersections', () => {
    const positions = new Float32Array(2048 * 9);
    for (let index = 0; index < 2048; index++) {
      const z = -index - 1;
      positions.set([-1, -1, z, 1, -1, z, 0, 1, z], index * 9);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    const raycaster = new THREE.Raycaster();
    raycaster.ray.set(new THREE.Vector3(), new THREE.Vector3(0, 0, -1));

    const hit = firstVisibleHit({
      raycaster,
      meshes: [mesh],
      clipping: clipOf(aboveMinusOnePointFive),
    });

    expect(hit?.distance).toBeCloseTo(2);
    expect(hit?.point.z).toBeCloseTo(-2);
  });

  it('should keep the hit between two narrow cutaways and reject the hits inside them', () => {
    // Triangles across the ray x = 0.5, z = 0 at y = 2 (75° about Z), 0.2 (22°) and -2 (284°).
    const mesh = createTrianglesMesh([2, 0.2, -2].map((y) => [0, y, -1, 1, y, -1, 0.5, y, 1]));
    const raycaster = new THREE.Raycaster(new THREE.Vector3(0.5, 10, 0), new THREE.Vector3(0, -1, 0));
    const wedge = (id: string, start: number): SectionCut => ({
      id,
      kind: 'revolution',
      axis: 'z',
      origin: [0, 0, 0],
      start,
      sweep: 60,
    });

    const hit = firstVisibleHit({
      raycaster,
      meshes: [mesh],
      clipping: clipOf(wedge('around +y', 60), wedge('around -y', 240)),
    });

    expect(hit?.point.y).toBeCloseTo(0.2);
  });

  it('should keep a hit on a cut face', () => {
    const mesh = createTrianglesMesh([
      [-1, -1, -1.5, 1, -1, -1.5, 0, 1, -1.5],
      [-1, -1, -2, 1, -1, -2, 0, 1, -2],
    ]);
    const raycaster = new THREE.Raycaster(new THREE.Vector3(), new THREE.Vector3(0, 0, -1));

    const hit = firstVisibleHit({ raycaster, meshes: [mesh], clipping: clipOf(aboveMinusOnePointFive) });

    expect(hit?.point.z).toBeCloseTo(-1.5);
  });

  it('should keep a hit on an oblique cut face that rounding puts a hair past it', () => {
    // The start face of a 45° to 135° cutaway about X lies on z = y. cos 45° and sin 45° round an ulp apart, so
    // (0, 0.5, 0.5), exactly on the face, tests 6e-17 past it: removed with no margin, and kept with the +ε one.
    const cutaway: SectionCut = {
      id: 'oblique',
      kind: 'revolution',
      axis: 'x',
      origin: [0, 0, 0],
      start: 45,
      sweep: 90,
    };
    const clipping = clipOf(cutaway);
    expect(isSectionRemoved([0, 0.5, 0.5], clipping.pieces)).toBe(true);
    const mesh = createTrianglesMesh([[-1, 0.25, 0.25, 1, 0.25, 0.25, 0, 1, 1]]);
    // Up from the kept side under the face, onto an exact point of it.
    const raycaster = new THREE.Raycaster(new THREE.Vector3(0, 0.5, 0), new THREE.Vector3(0, 0, 1));

    const hit = firstVisibleHit({ raycaster, meshes: [mesh], clipping });

    expect(hit?.point.toArray()).toEqual([0, 0.5, 0.5]);
  });

  it('should reject a hit on the plane the halves of a cutaway wider than 180° share', () => {
    // 45° to 315° about Z: the halves meet on the -X half of y = 0, inside the removed wedge.
    const mesh = createTrianglesMesh([[-1, 0, -1, -3, 0, -1, -2, 0, 1]]);
    const raycaster = new THREE.Raycaster(new THREE.Vector3(-2, 5, 0), new THREE.Vector3(0, -1, 0));
    const cutaway: SectionCut = { id: 'wide', kind: 'revolution', axis: 'z', origin: [0, 0, 0], start: 45, sweep: 270 };

    expect(firstVisibleHit({ raycaster, meshes: [mesh] })?.point.y).toBeCloseTo(0);
    expect(firstVisibleHit({ raycaster, meshes: [mesh], clipping: clipOf(cutaway) })).toBeUndefined();
  });

  describe('with a tree still building in the worker', () => {
    const building = (mesh: THREE.Mesh) => {
      let land!: () => void;
      const ready = new Promise<undefined>((resolve) => {
        land = () => {
          resolve(undefined);
        };
      });
      const { getBvh } = bvhCache;
      vi.spyOn(bvhCache, 'getBvh').mockImplementation((geometry) =>
        geometry === mesh.geometry ? undefined : getBvh(geometry),
      );
      vi.spyOn(bvhCache, 'getBvhStatus').mockImplementation((geometry) =>
        geometry === mesh.geometry ? { status: 'building' } : { status: 'ready' },
      );
      const ensure = vi.spyOn(bvhCache, 'ensureBvh').mockReturnValue(ready);
      return { land, ensure };
    };

    it('should be pending, not a miss, while the building mesh is nearer than every answered hit', async () => {
      const near = createTriangleMesh(-1);
      const far = createTriangleMesh(-2);
      const { land, ensure } = building(near);
      const raycaster = new THREE.Raycaster(new THREE.Vector3(), new THREE.Vector3(0, 0, -1));

      const pick = raycastFirstVisibleMeshHit({ raycaster, meshes: [near, far] });
      expect(pick.pending).toBe(true);
      expect(pick.hit).toBeUndefined();
      expect(ensure).toHaveBeenCalledWith(near.geometry);
      const notYet = Symbol('not yet');
      expect(await Promise.race([pick.whenReady, Promise.resolve(notYet)])).toBe(notYet);
      land();
      await expect(pick.whenReady).resolves.toBeUndefined();
    });

    it('should answer the nearer hit while a farther mesh builds', () => {
      const near = createTriangleMesh(-1);
      const far = createTriangleMesh(-2);
      building(far);
      const raycaster = new THREE.Raycaster(new THREE.Vector3(), new THREE.Vector3(0, 0, -1));

      const pick = raycastFirstVisibleMeshHit({ raycaster, meshes: [near, far] });
      expect(pick.pending).toBe(false);
      expect(pick.whenReady).toBeUndefined();
      expect(pick.hit?.object).toBe(near);
    });

    it('should skip a mesh whose build failed instead of waiting on it', () => {
      const near = createTriangleMesh(-1);
      const far = createTriangleMesh(-2);
      const { getBvh } = bvhCache;
      vi.spyOn(bvhCache, 'getBvh').mockImplementation((geometry) =>
        geometry === near.geometry ? undefined : getBvh(geometry),
      );
      vi.spyOn(bvhCache, 'getBvhStatus').mockReturnValue({ status: 'failed', reason: 'worker failed' });
      const ensure = vi.spyOn(bvhCache, 'ensureBvh');
      const raycaster = new THREE.Raycaster(new THREE.Vector3(), new THREE.Vector3(0, 0, -1));

      const pick = raycastFirstVisibleMeshHit({ raycaster, meshes: [near, far] });
      expect(pick.pending).toBe(false);
      expect(pick.hit?.object).toBe(far);
      expect(ensure).not.toHaveBeenCalled();
    });
  });
});

describe('section caps', () => {
  /** The three vertex indices of a non-indexed triangle. */
  const triangleCorners = (faceIndex: number | undefined): [number, number, number] => {
    const first = (faceIndex ?? -1) * 3;
    return [first, first + 1, first + 2];
  };
  /** A closed unit cube around `center`, single-sided like a model surface. */
  const cube = (center: readonly [number, number, number], size = 1): THREE.Mesh => {
    const geometry = new THREE.BoxGeometry(size, size, size).toNonIndexed();
    geometry.translate(...center);
    return new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.FrontSide }));
  };
  /** A single-sided floor facing +z at z = -3. */
  const floor = (): THREE.Mesh => {
    const geometry = new THREE.PlaneGeometry(10, 10).toNonIndexed();
    geometry.translate(0, 0, -3);
    return new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.FrontSide }));
  };
  /** Removes z > 0: the cube's top half. */
  const topOff: SectionCut = {
    id: 'cut-xy',
    kind: 'plane',
    plane: 'xy',
    offset: 0,
    isFlipped: false,
  };
  const down = (x = 0): THREE.Raycaster => new THREE.Raycaster(new THREE.Vector3(x, 0, 5), new THREE.Vector3(0, 0, -1));

  it('should pass through the cut solid to the surface behind without caps', () => {
    const solid = cube([0, 0, 0]);
    const ground = floor();
    const pick = raycastFirstVisibleMeshHit({
      raycaster: down(),
      meshes: [solid, ground],
      clipping: clipOf(topOff),
    });
    expect(pick.hit?.object).toBe(ground);
    expect(pick.cap).toBeUndefined();
  });

  it('should stop on the cap of the cut solid, facing the viewer, and name its cut', () => {
    const solid = cube([0, 0, 0]);
    const pick = raycastFirstVisibleMeshHit({
      raycaster: down(),
      meshes: [solid, floor()],
      clipping: clipOf(topOff),
      caps: true,
    });
    expect(pick.hit?.object).toBe(solid);
    expect(pick.hit?.distance).toBeCloseTo(5);
    expect(pick.hit?.point.z).toBeCloseTo(0);
    expect(pick.hit?.faceIndex).toBeUndefined();
    expect(pick.hit?.face?.normal.z).toBeCloseTo(1);
    expect(pick.cap?.cutId).toBe('cut-xy');
    /* The body is named by the triangle the ray leaves it through: the cube's bottom face. */
    const normal = new THREE.Triangle()
      .setFromAttributeAndIndices(solid.geometry.getAttribute('position'), ...triangleCorners(pick.cap?.bodyFaceIndex))
      .getNormal(new THREE.Vector3());
    expect(normal.z).toBeCloseTo(-1);
  });

  it('should miss the cap beside the solid', () => {
    const ground = floor();
    const pick = raycastFirstVisibleMeshHit({
      raycaster: down(2),
      meshes: [cube([0, 0, 0]), ground],
      clipping: clipOf(topOff),
      caps: true,
    });
    expect(pick.hit?.object).toBe(ground);
    expect(pick.cap).toBeUndefined();
  });

  it('should name the innermost part where the cap crosses nested parts', () => {
    const insert = cube([0, 0, -0.1], 0.2);
    const housing = cube([0, 0, -1], 3);
    /* Removes z > -0.1, which cuts both: the insert's next surface along the ray is nearer than the housing's. */
    const cut: SectionCut = {
      id: 'low',
      kind: 'plane',
      plane: 'xy',
      offset: -0.1,
      isFlipped: false,
    };
    const pick = raycastFirstVisibleMeshHit({
      raycaster: down(),
      meshes: [housing, insert],
      clipping: clipOf(cut),
      caps: true,
    });
    expect(pick.hit?.point.z).toBeCloseTo(-0.1);
    expect(pick.hit?.object).toBe(insert);
  });

  it('should name the innermost body of one mesh by a triangle of that body', () => {
    /* One mesh holds two bodies: the housing's 12 triangles, then the insert's. */
    const housing = cube([0, 0, -1], 3).geometry;
    const insert = cube([0, 0, -0.1], 0.2).geometry;
    const both = new THREE.Mesh(
      mergeGeometries([housing, insert]),
      new THREE.MeshBasicMaterial({ side: THREE.FrontSide }),
    );
    const cut: SectionCut = { id: 'low', kind: 'plane', plane: 'xy', offset: -0.1, isFlipped: false };
    const throughInsert = raycastFirstVisibleMeshHit({
      raycaster: down(),
      meshes: [both],
      clipping: clipOf(cut),
      caps: true,
    });
    expect(throughInsert.cap?.bodyFaceIndex).toBeGreaterThanOrEqual(12);
    const besideInsert = raycastFirstVisibleMeshHit({
      raycaster: down(0.5),
      meshes: [both],
      clipping: clipOf(cut),
      caps: true,
    });
    expect(besideInsert.cap?.bodyFaceIndex).toBeLessThan(12);
  });

  it('should stop on a cap below a removed part, and on the part itself without the cut', () => {
    const shelf = cube([0, 0, -1], 0.2);
    const solid = cube([0, 0, -2], 1);
    /* Removes z > -1.6: the shelf is gone, and the solid's cap at -1.6 is the first thing the ray meets. */
    const cut: SectionCut = {
      id: 'mid',
      kind: 'plane',
      plane: 'xy',
      offset: -1.6,
      isFlipped: false,
    };
    const pick = raycastFirstVisibleMeshHit({
      raycaster: down(),
      meshes: [shelf, solid],
      clipping: clipOf(cut),
      caps: true,
    });
    expect(pick.hit?.point.z).toBeCloseTo(-1.6);
    expect(pick.hit?.object).toBe(solid);
    const uncut = raycastFirstVisibleMeshHit({
      raycaster: down(),
      meshes: [shelf, solid],
      caps: true,
    });
    expect(uncut.hit?.object).toBe(shelf);
    expect(uncut.cap).toBeUndefined();
  });

  it('should find no cap when the section is off', () => {
    const solid = cube([0, 0, 0]);
    const pick = raycastFirstVisibleMeshHit({
      raycaster: down(),
      meshes: [solid],
      caps: true,
    });
    expect(pick.hit?.point.z).toBeCloseTo(0.5);
    expect(pick.cap).toBeUndefined();
  });
});
