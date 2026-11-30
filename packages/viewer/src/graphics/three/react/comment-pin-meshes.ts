/**
 * A comment pin's meshes: shared geometry and materials, and the parts each pin draws.
 *
 * A pin is drawn twice, once through the model (faint) and once against it (solid). Neither pass writes depth, so the
 * draw order alone decides whether an edge crossing the pin covers it: every part sits in
 * {@link viewportRenderTiers.modelAnnotation}, after every edge tier, emphasis included.
 *
 * @module
 */
import * as THREE from 'three';
import { viewportRenderTiers } from '#graphics/three/utils/render-order.utils.js';

/** Screen-space pin geometry, in CSS pixels. */
export const stemLength = 26;
const stemRadius = 1;
const footRadius = 5;

/**
 * The mark-up ink and its casing, as the `--markup-ink` token gives them to the DOM. A Three material takes a colour
 * value, and a pin must read the same on every theme and material, so the scene keeps them fixed.
 */
// oxlint-disable-next-line tau-lint/no-hardcoded-color -- the scene's copy of the `--markup-ink` token (charter D10).
export const markupInk = '#d6249f';
// oxlint-disable-next-line tau-lint/no-hardcoded-color -- the casing that keeps the ink legible on any material.
const markupCasing = '#ffffff';

/** One mesh of a pin, in pixels along +Y: the group that holds it is scaled to the screen and turned to the normal. */
export type PinPart = Readonly<{
  key: string;
  geometry: THREE.CylinderGeometry;
  material: THREE.MeshBasicMaterial;
  y: number;
  renderOrder: number;
}>;

/** The parts every pin of one look shares, and their disposal. */
export type PinResources = Readonly<{
  /** Every mesh of one pin, both passes, in draw order. */
  parts: readonly PinPart[];
  dispose: () => void;
}>;

/**
 * Builds the geometry and materials every pin of one look shares.
 *
 * @param opacity - The solid pass's opacity; the through-model pass is a fraction of it.
 * @returns The parts each pin draws, and their disposal.
 */
export const createPinResources = (opacity: number): PinResources => {
  const material = (color: string, alpha: number, depthTest: boolean): THREE.MeshBasicMaterial =>
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: alpha, depthTest, depthWrite: false });
  const foot = new THREE.CylinderGeometry(footRadius, footRadius, 0.8, 32);
  const footInk = new THREE.CylinderGeometry(footRadius - 1.5, footRadius - 1.5, 0.8, 32);
  const stemCasing = new THREE.CylinderGeometry(stemRadius + 1, stemRadius + 1, stemLength, 12);
  const stem = new THREE.CylinderGeometry(stemRadius, stemRadius, stemLength, 12);
  const base = viewportRenderTiers.modelAnnotation;
  const passes = [
    { alpha: 0.28 * opacity, depthTest: false, order: base },
    { alpha: opacity, depthTest: true, order: base + 2 },
  ].map(({ alpha, depthTest, order }) => ({
    casing: material(markupCasing, alpha, depthTest),
    ink: material(markupInk, alpha, depthTest),
    order,
  }));
  const parts = passes.flatMap(({ casing, ink, order }): PinPart[] => [
    // Foot: a disc lying in the surface, so the pin reads as planted and shows the surface's tilt.
    { key: `${order}:foot`, geometry: foot, material: casing, y: 0.4, renderOrder: order },
    { key: `${order}:foot-ink`, geometry: footInk, material: ink, y: 0.9, renderOrder: order + 1 },
    // Stem: along the surface normal, cased so it stays legible on any material.
    { key: `${order}:stem`, geometry: stemCasing, material: casing, y: stemLength / 2, renderOrder: order },
    { key: `${order}:stem-ink`, geometry: stem, material: ink, y: stemLength / 2, renderOrder: order + 1 },
  ]);
  return {
    parts,
    dispose() {
      for (const geometry of [foot, footInk, stemCasing, stem]) {
        geometry.dispose();
      }
      for (const pass of passes) {
        pass.casing.dispose();
        pass.ink.dispose();
      }
    },
  };
};
