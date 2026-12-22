/* eslint-disable @typescript-eslint/naming-convention -- WGSL slot names are snake_case. */
/**
 * The viewer's own shadow component over a WGSL field on WebGPU: the shadow the field casts on itself must come from the
 * field's own march, and show only while it matches the field that is drawn.
 */
import * as React from 'react';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { act } from '@testing-library/react';
import { advance, createRoot, extend, useFrame } from '@react-three/fiber';
import { createFieldProgram } from '@taucad/field-core';
import { viewerRenderProfile } from '@taucad/types/constants/viewer-render-profile';
import * as THREE from 'three';
import { WebGPURenderer } from 'three/webgpu';
import type { KeyLight } from '#graphics/three/ground/ground-self-shadow.js';
import { createFieldPresenter } from '#graphics/three/materials/field-presenter.node.js';
import type { FieldPresenter } from '#graphics/three/materials/field-presenter.node.js';
import { GroundShadow } from '#graphics/three/react/ground-shadow.jsx';
import { useKeyLight } from '#graphics/three/react/use-key-light.js';
import type * as ViewerEnvironmentModule from '#environment/viewer-environment.jsx';

vi.mock('#environment/viewer-environment.jsx', async (importOriginal) => {
  const actual = await importOriginal<typeof ViewerEnvironmentModule>();
  return {
    ...actual,
    useViewerEnvironment: () => ({
      ...actual.defaultViewerEnvironment,
      colorScheme: 'light',
      // The software adapter these rows run on leaves the key light out; the viewer's hardware tiers do not.
      renderTierOverride: { features: { selfShadow: 'coarse' } },
    }),
  };
});

vi.mock('#hooks/use-graphics.jsx', () => {
  const snapshot = {
    context: {
      artifactKey: 'field',
      displayRevision: 0,
      gltfPresentation: { presentedKey: undefined, presentedRevision: 0 },
      isLightsOn: false,
      isSectionViewActive: false,
      poseRevision: 0,
      restedPoseRevision: 0,
      upDirection: 'z',
    },
  };
  const graphics = { getSnapshot: () => snapshot };
  const select = (selector: (state: typeof snapshot) => unknown): unknown => selector(snapshot);
  const renderFrame = { anchorFrameId: 'tau:root', originMeters: [0, 0, 0], metersPerRenderUnit: 1 };
  return {
    useGraphics: () => graphics,
    useGraphicsSelector: select,
    useModelInteractionSelector: select,
    useRenderFrame: () => renderFrame,
  };
});

const { samples } = viewerRenderProfile.lighting.key;
const width = 64;
const height = 64;

/** A ball on a post, in bounds several times the solid as slider ranges declare them. */
const createPresenter = (): FieldPresenter =>
  createFieldPresenter(
    createFieldProgram({
      code: `var<private> m_radius: f32;
fn m_field(p: vec3f) -> f32 {
  return min(length(p - vec3f(0.0, 0.0, 14.0)) - m_radius, max(length(p.xy) - 2.0, abs(p.z - 6.0) - 6.0));
}`,
      entries: { field: 'm_field' },
      uniforms: [{ name: 'm_radius', type: 'f32', pointer: '/radius', value: 6 }],
      bounds: { min: [-40, -40, 0], max: [40, 40, 60] },
      part: { id: 'part', name: 'Part' },
    }),
  );

let keyLight: KeyLight | undefined;

function ShadowedModel({ presenter }: Readonly<{ presenter: FieldPresenter }>): React.JSX.Element {
  const modelRef = React.useRef<THREE.Group>(null);
  const light = useKeyLight(true, 'z');
  React.useLayoutEffect(() => {
    keyLight = light;
  }, [light]);
  useFrame(() => {
    presenter.mesh.parent!.updateWorldMatrix(true, false);
    presenter.setModuleToWorld(presenter.mesh.parent!.matrixWorld);
  });
  useFrame(({ camera, gl, scene }) => {
    light?.apply(camera, 1);
    gl.render(scene, camera);
  }, 1);
  return (
    <>
      <group ref={modelRef} scale={0.001}>
        <primitive object={presenter.mesh} />
      </group>
      {light ? <primitive object={light.light} /> : undefined}
      <GroundShadow isEnabled modelRef={modelRef} keyLight={light} />
    </>
  );
}

describe('the shadow a field casts on itself in the viewer', () => {
  let renderer: WebGPURenderer;
  const errors: string[] = [];

  beforeAll(async () => {
    extend({ Group: THREE.Group });
    renderer = new WebGPURenderer({
      canvas: document.createElement('canvas'),
      antialias: false,
      samples: 0,
      reversedDepthBuffer: true,
    });
    await renderer.init();
    const { device } = renderer.backend as unknown as { device: EventTarget };
    device.addEventListener('uncapturederror', (event) => {
      errors.push((event as Event & { error: { message: string } }).error.message);
    });
  });

  afterAll(() => {
    renderer.dispose();
  });

  it('should come from the field itself, a tile a frame, and hide while the field changes shape', async () => {
    const presenter = createPresenter();
    const drawKeyTile = vi.spyOn(presenter.ground, 'drawKeyTile');
    const root = createRoot(document.createElement('canvas'));
    const camera = new THREE.PerspectiveCamera(32, width / height, 0.001, 10);
    camera.up.set(0, 0, 1);
    camera.position.set(0.05, -0.08, 0.04);
    camera.lookAt(0, 0, 0.01);
    camera.updateMatrixWorld();
    const target = new THREE.RenderTarget(width, height);
    /** One frame, and the tiles it drew. */
    const frame = (): number => {
      const before = drawKeyTile.mock.calls.length;
      renderer.setRenderTarget(target);
      advance(performance.now());
      renderer.setRenderTarget(null);
      return drawKeyTile.mock.calls.length - before;
    };
    const settle = async (): Promise<void> => {
      await vi.waitFor(
        () => {
          expect(frame()).toBeLessThanOrEqual(1);
          expect(keyLight?.isShadowShown).toBe(true);
        },
        { timeout: 30_000, interval: 5 },
      );
    };
    try {
      await act(async () => {
        await root.configure({
          camera,
          frameloop: 'never',
          gl: renderer,
          dpr: 1,
          size: { height, left: 0, top: 0, width },
        });
      });
      await act(async () => {
        root.render(<ShadowedModel presenter={presenter} />);
      });

      await settle();
      expect(drawKeyTile).toHaveBeenCalledTimes(samples);
      // The atlas is fitted to the solid the floor's trace found, not to the bounds, which are 80 mm across.
      expect(drawKeyTile.mock.calls[0]![1].size[0]).toBeLessThan(0.05);
      // Frames that change nothing draw nothing.
      expect(frame()).toBe(0);

      presenter.writeValues({ m_radius: 8 });
      expect(frame()).toBe(0);
      expect(keyLight?.isShadowShown).toBe(false);

      await settle();
      expect(drawKeyTile).toHaveBeenCalledTimes(2 * samples);
      expect(errors).toEqual([]);
    } finally {
      await act(async () => {
        root.unmount();
      });
      presenter.dispose();
      target.dispose();
    }
  });
});
