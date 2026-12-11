/**
 * The ground composite: one floor quad that draws the dark scheme's floor light, the baked area shadow and the contact
 * seam over the backdrop. The layers are mixed in display sRGB, as the approved frames were, and the result is handed
 * to the linear framebuffer as one colour and alpha that reproduce it over the backdrop. Tau Brain
 * `research/viewer-ground-shadow-blueprint.md` (Composite, Camera below the floor).
 *
 * @module
 */

import { BufferAttribute, BufferGeometry, DataTexture, DoubleSide, Mesh, Vector2, Vector3 } from 'three';
import type { Scene } from 'three';
import { NodeMaterial } from 'three/webgpu';
import type { Node } from 'three/webgpu';
import {
  Fn,
  abs,
  cameraPosition,
  dot,
  exp,
  float,
  length,
  max,
  min,
  mix,
  positionWorld,
  pow,
  sRGBTransferEOTF,
  screenUV,
  select,
  smoothstep,
  texture,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { viewerRenderProfile } from '@taucad/types/constants/viewer-render-profile';
import type { ViewerColorScheme } from '@taucad/types/constants/viewer-render-profile';
import type { GroundBasis, GroundFrame } from '#graphics/three/ground/ground-frame.js';
import { groundPoint } from '#graphics/three/ground/ground-shadow-bake.js';
import type { GroundShadowTextures } from '#graphics/three/ground/ground-shadow-bake.js';
import { createBackdropNode, pixelNoise, toDisplay } from '#graphics/three/ground/backdrop.js';

/* oxlint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument -- TSL fluent builder is typed loosely in @types/three. */

const { ground } = viewerRenderProfile;

const displayColor = (hex: number): Vector3 => new Vector3(...toDisplay(hex));

/** A transparent texel for a layer that has nothing baked. */
const emptyTexture = (): DataTexture => {
  const empty = new DataTexture(new Uint8Array(4), 1, 1);
  empty.needsUpdate = true;
  return empty;
};

const luminance = (color: Node): Node<'float'> => dot(color as Node<'vec3'>, vec3(0.2126, 0.7152, 0.0722));

/**
 * The floor quad and the uniforms that place and tint it.
 *
 * @public
 */
export type GroundComposite = Readonly<{
  /** The quad: add it to the overlay scene. */
  mesh: Mesh;
  /** Place the quad and its layers for a frame and its baked textures. */
  update: (frame: GroundFrame, basis: GroundBasis, textures: GroundShadowTextures) => void;
  /** Tint for a colour scheme. */
  setScheme: (scheme: ViewerColorScheme) => void;
  /** Fade every layer (0 hides the quad), for the camera's elevation above the floor. */
  setFade: (fade: number) => void;
  /** The shadow's centre on the floor, in world units. */
  center: () => Vector3;
  /** Release the quad's resources. */
  dispose: () => void;
}>;

/**
 * Build the ground composite for a root scene, whose published backdrop it blends over.
 *
 * @param scene - The root scene.
 * @returns The composite.
 * @public
 */
export const createGroundComposite = (scene: Scene): GroundComposite => {
  const empty = emptyTexture();
  const center = uniform(new Vector3());
  const across = uniform(new Vector3(1, 0, 0));
  const along = uniform(new Vector3(0, 1, 0));
  const up = uniform(new Vector3(0, 0, 1));
  const sides = uniform(new Vector2(1, 1));
  const halfExtents = uniform(new Vector2(1, 1));
  const sigma = uniform(1);
  // Display sRGB, as plain vectors so nothing colour-manages them.
  const shadowColor = uniform(new Vector3());
  const lightColor = uniform(new Vector3());
  const areaOpacity = uniform(0);
  const areaGamma = uniform(1);
  const contactOpacity = uniform(0);
  const lightOpacity = uniform(0);
  const fade = uniform(1);
  const areaTexture = texture(empty);
  const contactTexture = texture(empty);
  const backdrop = createBackdropNode(scene);

  const edge = (coordinates: Node<'vec2'>): Node<'float'> => {
    const offset = abs(coordinates.sub(0.5)).mul(2);
    return float(1).sub(smoothstep(ground.edgeFade, 1, max(offset.x, offset.y)));
  };

  const material = new NodeMaterial();
  material.name = 'TauGroundShadowComposite';
  // oxlint-disable-next-line eslint/new-cap -- Three TSL shader-function factory.
  material.fragmentNode = Fn(() => {
    const local = positionWorld.sub(center);
    // Far floor seen at a grazing angle packs a wide stretch of the layers into a few rows of pixels, which reads as a
    // hard horizon: fade the floor out as the view grazes it.
    const toEye = cameraPosition.sub(positionWorld).normalize();
    const facing = abs(dot(toEye, up));
    const grazing = smoothstep(ground.grazingFade.shadow[0], ground.grazingFade.shadow[1], facing);
    const lightGrazing = smoothstep(ground.grazingFade.light[0], ground.grazingFade.light[1], facing);
    const point = vec2(dot(local, across), dot(local, along));

    const areaUv = point.div(sides.x).add(0.5);
    const area = areaTexture.sample(areaUv).a.max(0).toVar();
    area.mulAssign(float(0.8).mix(1, area));
    area.mulAssign(edge(areaUv));
    area.assign(pow(area, areaGamma).mul(areaOpacity).mul(fade).mul(grazing));

    // The seam was seen from below, so its `u` runs against `across`.
    const contactUv = vec2(point.x.negate(), point.y).div(sides.y).add(0.5);
    const contact = contactTexture
      .sample(contactUv)
      .a.max(0)
      .mul(edge(contactUv))
      .mul(contactOpacity)
      .mul(fade)
      .mul(grazing);

    // Distance outside the footprint's rounded rectangle, for the floor light.
    const radius = min(halfExtents.x, halfExtents.y);
    const outside = abs(point).sub(halfExtents).add(radius);
    const distance = max(
      length(max(outside, 0))
        .add(min(max(outside.x, outside.y), 0))
        .sub(radius),
      0,
    );
    const light = lightOpacity
      .mul(exp(distance.div(sigma).pow(2).negate()))
      .mul(fade)
      .mul(lightGrazing);

    const behind = backdrop.color(screenUV);
    const shadow: Node<'vec3'> = shadowColor;
    const lit: Node<'vec3'> = lightColor;
    const target = mix(mix(mix(behind, lit, light), shadow, area), shadow, contact).add(pixelNoise().sub(0.5).div(255));

    // Hand the display-space result to the linear framebuffer: one colour (the shadow's when it darkens, the light's
    // when it brightens) and the alpha that lands on the target's luminance over the backdrop.
    const behindLinear = luminance(sRGBTransferEOTF(behind));
    const targetLinear = luminance(sRGBTransferEOTF(target.clamp()));
    const shadowLinear = sRGBTransferEOTF(shadow);
    const lightLinear = sRGBTransferEOTF(lit);
    const darkens = targetLinear.lessThan(behindLinear);
    const alpha = darkens
      .select(
        behindLinear.sub(targetLinear).div(behindLinear.sub(luminance(shadowLinear)).max(1e-5)),
        targetLinear.sub(behindLinear).div(luminance(lightLinear).sub(behindLinear).max(1e-5)),
      )
      .clamp()
      .toVar();
    alpha.lessThanEqual(0).discard();
    return vec4(select(darkens, shadowLinear, lightLinear) as Node<'vec3'>, alpha);
  })();
  material.transparent = true;
  material.depthTest = true;
  material.depthWrite = false;
  // Double-sided, so the elevation fade, not face culling, decides what a camera under the floor sees.
  material.side = DoubleSide;
  material.toneMapped = false;

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(12), 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  const mesh = new Mesh(geometry, material);
  mesh.name = 'ground-shadow';
  mesh.frustumCulled = false;
  mesh.renderOrder = -1;
  mesh.visible = false;

  let hasFrame = false;
  let fadeValue = 1;
  let scheme: ViewerColorScheme = 'light';
  let frameFades = { area: 1, contact: 1 };
  const applyScheme = (): void => {
    const tint = ground.colorSchemes[scheme];
    shadowColor.value.copy(displayColor(tint.color));
    areaGamma.value = tint.areaGamma;
    areaOpacity.value = tint.areaOpacity * frameFades.area;
    contactOpacity.value = tint.contactOpacity * frameFades.contact;
    const { floorLight } = tint;
    lightOpacity.value = floorLight ? floorLight.opacity : 0;
    lightColor.value.copy(floorLight ? displayColor(floorLight.color) : new Vector3(1, 1, 1));
  };
  const refreshVisibility = (): void => {
    mesh.visible = hasFrame && fadeValue > 0.001;
  };

  return {
    mesh,
    update(frame, basis, textures) {
      const { floorLight } = ground.colorSchemes.dark;
      const lightSigma = floorLight.falloff * Math.max(frame.footprint, floorLight.minFalloff * frame.diagonal);
      const lightHalf = Math.max(...frame.halfExtents) + floorLight.extent * lightSigma;
      const half = Math.max(frame.areaSide / 2, frame.contactSide / 2, lightHalf);
      // Just above the floor, so the part's own floor faces keep it hidden from below.
      const level = frame.floor + 2e-5 * frame.diagonal;
      const corners = [
        [-half, -half],
        [half, -half],
        [half, half],
        [-half, half],
      ] as const;
      const position = geometry.getAttribute('position') as BufferAttribute;
      for (const [index, [u, v]] of corners.entries()) {
        const point = groundPoint(basis, [frame.center[0] + u, frame.center[1] + v], level);
        position.setXYZ(index, point.x, point.y, point.z);
      }
      position.needsUpdate = true;
      geometry.computeBoundingSphere();
      center.value.copy(groundPoint(basis, frame.center, frame.floor));
      across.value.set(...basis.across);
      along.value.set(...basis.along);
      up.value.set(...basis.up);
      sides.value.set(frame.areaSide, frame.contactSide);
      halfExtents.value.set(frame.halfExtents[0], frame.halfExtents[1]);
      sigma.value = lightSigma;
      areaTexture.value = textures.area;
      contactTexture.value = textures.contact ?? empty;
      frameFades = { area: frame.areaFade, contact: textures.contact ? frame.contactFade : 0 };
      hasFrame = true;
      applyScheme();
      refreshVisibility();
    },
    setScheme(next) {
      scheme = next;
      applyScheme();
    },
    setFade(next) {
      fadeValue = next;
      fade.value = next;
      refreshVisibility();
    },
    center: () => center.value,
    dispose() {
      geometry.dispose();
      material.dispose();
      empty.dispose();
    },
  };
};

/* oxlint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument */
