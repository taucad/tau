/**
 * How a prim looks, from the material bound to it: one colour or picture and one finish for each part. The nearest
 * binding up the tree counts, and without a material the nearest single `primvars:displayColor`.
 */

import { resolveAsset } from '#project-files.js';
import type { ProjectFiles } from '#project-files.js';
import type { Stage } from '#stage.js';
import { numbersOf } from '#transform.js';
import { ancestorsOf, parentPath } from '#usd-path.js';

/** A picture on a surface, laid on from the six sides of the part's own space. */
export type LookPicture = Readonly<{
  /** Rooted path of the file. */
  path: string;
  /**
   * A point that is `s` millimetres across a side and `t` up it is at `(s * a + t * b, s * c + t * d)` in the picture,
   * counted in pictures.
   */
  placement: readonly [a: number, b: number, c: number, d: number];
}>;

/** The surface of a part. Colours are linear. */
export type Look = Readonly<{
  color: readonly [number, number, number, number];
  metalness: number;
  roughness: number;
  picture?: LookPicture;
}>;

/** How much of a surface a picture covers unless the material scales it, in millimetres. */
const pictureCovers = 100;

/** Where a kind of surface keeps what is drawn, and the roughness of one that gives none. */
type SurfaceInputs = Readonly<{ color: string; opacity: string; metalness: string; roughness: string; satin: number }>;

const surfaces = new Map<unknown, SurfaceInputs>([
  [
    'UsdPreviewSurface',
    { color: 'diffuseColor', opacity: 'opacity', metalness: 'metallic', roughness: 'roughness', satin: 0.5 },
  ],
  [
    'ND_open_pbr_surface_surfaceshader',
    {
      color: 'base_color',
      opacity: 'geometry_opacity',
      metalness: 'base_metalness',
      roughness: 'specular_roughness',
      satin: 0.3,
    },
  ],
  [
    'ND_standard_surface_surfaceshader',
    { color: 'base_color', opacity: 'opacity', metalness: 'metalness', roughness: 'specular_roughness', satin: 0.2 },
  ],
]);

/** The prim that an input takes its value from. */
const sourceOf = (stage: Stage, path: string, name: string): string | undefined =>
  stage.attribute(path, name)?.connections[0]?.replace(/\.[^/]*$/, '');

// oxlint-disable-next-line max-params -- A stage, its files and a place in it.
const pictureOf = (
  stage: Stage,
  files: ProjectFiles,
  shader: string,
  input: string,
): Readonly<{ picture: LookPicture; tint: readonly number[] }> | undefined => {
  const image = sourceOf(stage, shader, input);
  if (image === undefined || stage.value(image, 'info:id') !== 'UsdUVTexture') {
    return undefined;
  }
  const asset = stage.asset(image, 'inputs:file');
  const path = asset && resolveAsset(asset.path, asset.anchor);
  if (path === undefined || files.kindOf(path) !== 'picture') {
    return undefined;
  }
  const tint = numbersOf(stage.value(image, 'inputs:scale'));
  const placed = sourceOf(stage, image, 'inputs:st');
  const isPlaced = placed !== undefined && stage.value(placed, 'info:id') === 'UsdTransform2d';
  const [across = 1, up = 1] = isPlaced ? numbersOf(stage.value(placed, 'inputs:scale')) : [];
  const [turn = 0] = isPlaced ? numbersOf(stage.value(placed, 'inputs:rotation')) : [];
  const [sine, cosine] = [Math.sin((turn * Math.PI) / 180), Math.cos((turn * Math.PI) / 180)];
  // USD scales first and turns after.
  const [x, y] = [across / pictureCovers, up / pictureCovers];
  return {
    picture: { path, placement: [cosine * x, -sine * y, sine * x, cosine * y] },
    tint: tint.length >= 3 ? tint : [1, 1, 1],
  };
};

const share = (value: unknown, otherwise: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : otherwise;

const materialOf = (stage: Stage, path: string): string | undefined => {
  let found: string | undefined;
  for (const at of ancestorsOf(path)) {
    const [material] = stage.targets(at, 'material:binding');
    if (material !== undefined) {
      const isStronger =
        stage.relationshipMetadata(at, 'material:binding', 'bindMaterialAs') === 'strongerThanDescendants';
      found = found === undefined || isStronger ? material : found;
    }
  }
  return found;
};

/**
 * The look that the assembly gives a prim.
 *
 * @param stage - The stage.
 * @param files - Its files, for the pictures.
 * @param path - The prim.
 * @returns The look, or `undefined` when nothing says and the part keeps its own.
 */
export const lookOf = (stage: Stage, files: ProjectFiles, path: string): Look | undefined => {
  const material = materialOf(stage, path);
  for (const output of material === undefined ? [] : ['outputs:surface', 'outputs:mtlx:surface']) {
    const shader = sourceOf(stage, material!, output);
    const surface = shader === undefined ? undefined : surfaces.get(stage.value(shader, 'info:id'));
    if (shader === undefined || !surface) {
      continue;
    }
    const color = `inputs:${surface.color}`;
    const textured = pictureOf(stage, files, shader, color);
    const [red, green, blue] = textured?.tint ?? numbersOf(stage.value(shader, color));
    if (red !== undefined && green !== undefined && blue !== undefined) {
      return {
        color: [red, green, blue, share(stage.value(shader, `inputs:${surface.opacity}`), 1)],
        metalness: share(stage.value(shader, `inputs:${surface.metalness}`), 0),
        roughness: share(stage.value(shader, `inputs:${surface.roughness}`), surface.satin),
        ...(textured ? { picture: textured.picture } : {}),
      };
    }
  }
  for (let at = path; at !== '/'; at = parentPath(at)) {
    const color = numbersOf(stage.value(at, 'primvars:displayColor'));
    if (color.length === 3) {
      const [opacity] = numbersOf(stage.value(at, 'primvars:displayOpacity'));
      return { color: [color[0]!, color[1]!, color[2]!, share(opacity, 1)], metalness: 0, roughness: 0.6 };
    }
  }
  return undefined;
};
