/**
 * Presentation board geometry.
 *
 * Builds the printed circuit board as a stack of real layers from circuit JSON, in place of
 * `circuit-json-to-gltf`'s single textured slab: an FR-4 core, a solder mask that conforms over the
 * copper (raised by the copper's thickness, bevelled at its edges and toned by the mask's translucency), exposed pad
 * finish, silkscreen and plated barrels, each with its own PBR material. Every layer is polygon geometry, so it stays
 * sharp at any zoom and no raster texture is needed. Polygons are built with Manifold's `CrossSection` booleans and
 * extruded to thin solids; the bevelled mask is a height field from the lazily loaded engine
 * (`engine/board-relief.ts`).
 *
 * Coordinates match the converter's scene: Y-up millimetres with scene X = -pcb.x and scene Z = pcb.y,
 * so the converter's component bodies sit on this board unchanged.
 */

import { Document } from '@gltf-transform/core';
import type { Extension, Material, Node } from '@gltf-transform/core';
import {
  laminateColor,
  laminateInOpening,
  maskExpansion,
  maskOverCopper,
  maskOverHole,
  maskThicknessOverCopper,
  maskThicknessOverKnee,
  maskThicknessOverLaminate,
} from '#engine/mask-optics.js';
import { creaseCosine } from '#engine/shading.js';
import { allExtensions } from '@taucad/geometry-core';
import { sha256String } from '@taucad/runtime/kernel';

import type { BoardColors, Rgb } from '#board-colors.js';
import { boardColorsOf } from '#board-colors.js';
import { compactGeometry } from '#engine/compact-geometry.js';
import type { BoardHeights, BoardSurface, BoardTools } from '#engine/board-units.js';
import { UnitCache } from '#unit-cache.js';

// =============================================================================
// Style
// =============================================================================

/** Exposed-copper surface finish. @public */
export type BoardFinish = 'enig' | 'hasl' | 'bare';

/** Presentation options read from the board view options. @public */
export type BoardPresentationOptions = {
  /** Surface finish of exposed pads; ENIG (gold) by default. */
  finish?: BoardFinish;
};

/**
 * Each finish's base colour (sRGB) and roughness, metallic. ENIG is a flat, uniform, matte gold deposit over
 * micro-etched copper: gold's measured normal-incidence reflectance, linear (1, 0.766, 0.336) (Hoffman 2015, the same
 * gold the component materials give pins), so pads and pins are one gold. Its roughness keeps a pad from mirroring the
 * dark parts of the room around it. Bare copper is micro-etched too: between copper's reflectance, which reads pink,
 * and a brick orange.
 */
const finishColors: Record<BoardFinish, { color: Rgb; roughness: number }> = {
  enig: { color: [1, 0.889, 0.615], roughness: 0.45 },
  hasl: { color: [0.86, 0.87, 0.88], roughness: 0.3 },
  bare: { color: [0.93, 0.62, 0.47], roughness: 0.4 },
};

/** The laminate's colour ({@link laminateColor}), matte as a routed glass-epoxy edge is. */
const coreStyle: { color: Rgb; roughness: number } = {
  color: laminateColor,
  roughness: 0.85,
};

/**
 * The roughness of the laminate's moulded top and bottom faces, matte. Their colour is derived per opening width
 * ({@link laminateInOpening}); the routed edge keeps {@link coreStyle}.
 */
const laminateFaceRoughness = 0.7;

/** Converts sRGB (0–1) to linear, as glTF base colours are linear. */
const toLinear = (value: number): number => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
const linear = (rgb: Rgb): [number, number, number, number] => [
  toLinear(rgb[0]),
  toLinear(rgb[1]),
  toLinear(rgb[2]),
  1,
];

// =============================================================================
// Layer stack (millimetres)
// =============================================================================

const copperThickness = 0.035;
/** The material every exposed pad wears, whichever {@link BoardFinish} it shows. */
const finishMaterialName = 'pcb-finish';
/** The materials plated with the finish: the pads', and the bores' (`engine/bore-wall.ts`), which clones it. */
const platedMaterials: ReadonlySet<string> = new Set([finishMaterialName, 'pcb-barrel']);

/** The exposed pad finish's thickness over the copper: ENIG's 3 to 6 µm of nickel under a gold flash. */
const finishThickness = 0.004;
/**
 * Height of a pad's surface above the core face: the copper and 4 µm of finish plated on it. A part stands on its pads,
 * so every part is seated at this height outward from its side of the board, and no part wall shares height with a
 * pad's finish wall or a mask opening's wall. @public
 */
export const padSurfaceHeight = copperThickness + finishThickness;
const maskThickness = maskThicknessOverLaminate;
const silkscreenThickness = 0.012;
const barrelWall = 0.025;
type Side = 'top' | 'bottom';

/** The colour of each layer the board's own colours reach. */
const boardLayerColors = (board: { type: string }) => {
  const colors = boardColorsOf(board);
  return {
    ...colors,
    maskOverCopperColor: maskOverCopper(colors.maskColor),
    bottomMaskOverCopperColor: maskOverCopper(colors.bottomMaskColor),
    maskOverHoleColor: maskOverHole(colors.maskColor),
    bottomMaskOverHoleColor: maskOverHole(colors.bottomMaskColor),
  };
};

// =============================================================================
// Meshing
// =============================================================================

type LayerMaterials = {
  core: Material;
  finish: Material;
  mask: Record<Side, Material>;
  maskOverCopper: Record<Side, Material>;
  maskOverHole: Record<Side, Material>;
  silkscreen: Record<Side, Material>;
};

/**
 * The finish of a liquid photoimageable solder mask: the perceptual roughness of its one optical interface, air to
 * resin. Fabricators sell mask colours glossy by default and matte as an option; a glossy mask (about 70 to 82 gloss
 * units at 60°) shows a light source's mirror image, a satin one (Taiyo describes PSR-4000 green so) blurs it with a
 * matting agent, and a matte one spreads it out. The roughness for each is an estimate. Every mask is satin: its
 * highlight is broad enough to read a trace's relief under an opaque black or white mask without the mirror glare of a
 * glossy coat.
 */
const maskFinishRoughness = { glossy: 0.25, satin: 0.45, matte: 0.8 } as const;
/** The finish every mask has. */
const maskFinish: keyof typeof maskFinishRoughness = 'satin';

/**
 * A liquid photoimageable solder mask. Cured LPI has one optical interface, air to resin, and a pigmented body under
 * it that only scatters. The clear coat is that interface: index 1.5 (F0 0.04, as the glTF coat is defined), at full
 * strength, with the roughness of the mask's finish ({@link maskFinish}). The base under it is the body: diffuse, with
 * its own specular lobe switched off, since there is no second interface inside the resin to reflect from.
 */
const maskRoughness = 0.6;
const maskSpecular = 0;
const maskCoat = { factor: 1, roughness: maskFinishRoughness[maskFinish] } as const;

const createMaterials = (
  document: Document,
  colors: ReturnType<typeof boardLayerColors>,
  options: BoardPresentationOptions,
): LayerMaterials => {
  const specularExtension = allExtensions.find((extension) => extension.EXTENSION_NAME === 'KHR_materials_specular') as
    | (new (document: Document) => Extension)
    | undefined;
  const specular = specularExtension ? document.createExtension(specularExtension) : undefined;
  // oxlint-disable-next-line eslint/max-params -- a material's PBR factors, read as one row per layer below.
  const make = (name: string, rgb: Rgb, roughness: number, metallic = 0, specularFactor?: number): Material => {
    const material = document
      .createMaterial(name)
      .setBaseColorFactor(linear(rgb))
      .setRoughnessFactor(roughness)
      .setMetallicFactor(metallic);
    if (specularFactor !== undefined && specular) {
      const property = (
        specular as unknown as {
          createSpecular: () => { setSpecularFactor: (v: number) => unknown };
        }
      ).createSpecular();
      property.setSpecularFactor(specularFactor);
      material.setExtension('KHR_materials_specular', property as unknown as Parameters<Material['setExtension']>[1]);
    }
    return material;
  };
  const clearcoatExtension = allExtensions.find(
    (extension) => extension.EXTENSION_NAME === 'KHR_materials_clearcoat',
  ) as (new (document: Document) => Extension) | undefined;
  const clearcoat = clearcoatExtension ? document.createExtension(clearcoatExtension) : undefined;
  // A solder mask: the diffuse body under the coat that is its surface.
  const makeMask = (name: string, rgb: Rgb): Material => {
    const material = make(name, rgb, maskRoughness, 0, maskSpecular);
    if (clearcoat) {
      const property = (
        clearcoat as unknown as {
          createClearcoat: () => {
            setClearcoatFactor: (v: number) => unknown;
            setClearcoatRoughnessFactor: (v: number) => unknown;
          };
        }
      ).createClearcoat();
      property.setClearcoatFactor(maskCoat.factor);
      property.setClearcoatRoughnessFactor(maskCoat.roughness);
      material.setExtension('KHR_materials_clearcoat', property as unknown as Parameters<Material['setExtension']>[1]);
    }
    return material;
  };
  const finish = finishColors[options.finish ?? 'enig'];
  return {
    core: make('pcb-core', coreStyle.color, coreStyle.roughness),
    finish: make(finishMaterialName, finish.color, finish.roughness, 1),
    mask: {
      top: makeMask('pcb-mask-top', colors.maskColor),
      bottom: makeMask('pcb-mask-bottom', colors.bottomMaskColor),
    },
    maskOverCopper: {
      top: makeMask('pcb-mask-copper-top', colors.maskOverCopperColor),
      bottom: makeMask('pcb-mask-copper-bottom', colors.bottomMaskOverCopperColor),
    },
    maskOverHole: {
      top: makeMask('pcb-mask-hole-top', colors.maskOverHoleColor),
      bottom: makeMask('pcb-mask-hole-bottom', colors.bottomMaskOverHoleColor),
    },
    silkscreen: {
      top: make('pcb-silkscreen-top', colors.silkColor, 0.65),
      bottom: make('pcb-silkscreen-bottom', colors.bottomSilkColor, 0.65),
    },
  };
};

/**
 * What a pad finish makes of a board's material. The finish is material only: no geometry depends on it.
 *
 * @param materialName - The name of a material {@link buildPresentationBoard} made.
 * @param finish - The finish; ENIG when omitted, as when building.
 * @returns The material's colour and roughness, or `undefined` for a material that is not plated copper.
 * @public
 */
export const boardFinishStyle = (
  materialName: unknown,
  finish: BoardFinish = 'enig',
): { readonly baseColorFactor: [number, number, number, number]; readonly roughnessFactor: number } | undefined => {
  const { color, roughness } = finishColors[finish];
  return typeof materialName === 'string' && platedMaterials.has(materialName)
    ? { baseColorFactor: linear(color), roughnessFactor: roughness }
    : undefined;
};

/**
 * Extrude the laminate and append it to `node`'s mesh, each part flat-shaded in the material given for it, divided by
 * triangle normal: its walls, its top face and its bottom face. A part given none is left out.
 */
const addLaminate: BoardTools['addLaminate'] = ({ document, node }, area, { half, walls, top, bottom }) => {
  if (area.isEmpty() || half <= 0) {
    return;
  }
  const extruded = area.extrude(2 * half);
  const solid = extruded.translate([0, 0, -half]);
  extruded.delete();
  const mesh = solid.getMesh();
  solid.delete();
  const { numProp, vertProperties, triVerts } = mesh;
  const triangleCount = triVerts.length / 3;
  if (triangleCount === 0) {
    return;
  }
  const positions = new Float32Array(triangleCount * 9);
  // Each triangle's area-weighted normal, in the converter's scene frame, and that normal at unit length.
  const areas = new Float64Array(triangleCount * 3);
  const units = new Float64Array(triangleCount * 3);
  // The triangles at each vertex: those of vertex v are `touching[starts[v]]` up to `touching[starts[v + 1]]`.
  const starts = new Int32Array(vertProperties.length / numProp + 1);
  const xyz = new Float64Array(9);
  for (let tri = 0; tri < triangleCount; tri++) {
    for (let corner = 0; corner < 3; corner++) {
      const vertex = triVerts[tri * 3 + corner]!;
      // PCB (x, y, z) to the converter's scene (-x, z, y): a proper rotation, so winding holds.
      xyz[corner * 3] = -vertProperties[vertex * numProp]!;
      xyz[corner * 3 + 1] = vertProperties[vertex * numProp + 2]!;
      xyz[corner * 3 + 2] = vertProperties[vertex * numProp + 1]!;
      starts[vertex + 1]! += 1;
    }
    positions.set(xyz, tri * 9);
    const [ux, uy, uz] = [xyz[3]! - xyz[0]!, xyz[4]! - xyz[1]!, xyz[5]! - xyz[2]!];
    const [vx, vy, vz] = [xyz[6]! - xyz[0]!, xyz[7]! - xyz[1]!, xyz[8]! - xyz[2]!];
    const [x, y, z] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const length = Math.hypot(x, y, z) || 1;
    areas[tri * 3] = x;
    areas[tri * 3 + 1] = y;
    areas[tri * 3 + 2] = z;
    units[tri * 3] = x / length;
    units[tri * 3 + 1] = y / length;
    units[tri * 3 + 2] = z / length;
  }
  for (let vertex = 1; vertex < starts.length; vertex++) {
    starts[vertex]! += starts[vertex - 1]!;
  }
  const touching = new Int32Array(triangleCount * 3);
  const filled = starts.slice(0, -1);
  for (const [corner, vertex] of triVerts.entries()) {
    touching[filled[vertex]!] = Math.floor(corner / 3);
    filled[vertex]! += 1;
  }
  // A corner's normal is the mean of the faces at its vertex within the crease angle of its own face, so a round
  // outline's walls shade smoothly while the wall-to-top edge and sharp corners stay crisp.
  const normals = new Float32Array(triangleCount * 9);
  for (let corner = 0; corner < triangleCount * 3; corner++) {
    const own = Math.floor(corner / 3) * 3;
    const vertex = triVerts[corner]!;
    let [x, y, z] = [0, 0, 0];
    for (let at = starts[vertex]!; at < starts[vertex + 1]!; at++) {
      const other = touching[at]! * 3;
      const cosine =
        units[other]! * units[own]! + units[other + 1]! * units[own + 1]! + units[other + 2]! * units[own + 2]!;
      if (cosine >= creaseCosine) {
        x += areas[other]!;
        y += areas[other + 1]!;
        z += areas[other + 2]!;
      }
    }
    const length = Math.hypot(x, y, z);
    normals[corner * 3] = length > 0 ? x / length : units[own]!;
    normals[corner * 3 + 1] = length > 0 ? y / length : units[own + 1]!;
    normals[corner * 3 + 2] = length > 0 ? z / length : units[own + 2]!;
  }
  const buffer = document.getRoot().listBuffers()[0] ?? document.createBuffer();
  let target = node.getMesh();
  if (!target) {
    target = document.createMesh('pcb');
    node.setMesh(target);
  }
  // The top face looks along the board's normal (scene Y), the bottom face against it and a wall across it.
  const partOf = (tri: number): Material | undefined => {
    const up = units[tri * 3 + 1]!;
    if (Math.abs(up) <= 0.5) {
      return walls;
    }
    return up > 0 ? top : bottom;
  };
  for (const material of new Set([walls, top, bottom])) {
    if (!material) {
      continue;
    }
    const kept = Array.from({ length: triangleCount }, (_, tri) => tri).filter((tri) => partOf(tri) === material);
    if (kept.length === 0) {
      continue;
    }
    const pick = (source: Float32Array<ArrayBuffer>): Float32Array<ArrayBuffer> => {
      const out = new Float32Array(kept.length * 9);
      for (const [index, tri] of kept.entries()) {
        out.set(source.subarray(tri * 9, tri * 9 + 9), index * 9);
      }
      return out;
    };
    const primitive = document
      .createPrimitive()
      .setMaterial(material)
      .setAttribute('POSITION', document.createAccessor().setType('VEC3').setArray(pick(positions)).setBuffer(buffer))
      .setAttribute('NORMAL', document.createAccessor().setType('VEC3').setArray(pick(normals)).setBuffer(buffer));
    target.addPrimitive(primitive);
  }
};

const boardHeights: BoardHeights = {
  finish: padSurfaceHeight,
  foot: maskThickness,
  knee: copperThickness + maskThicknessOverKnee,
  top: copperThickness + maskThicknessOverCopper,
  silkscreen: silkscreenThickness,
  wall: barrelWall,
  mouths: {
    finish: padSurfaceHeight,
    maskOverCopper: copperThickness + maskThicknessOverCopper,
    maskOverLaminate: maskThickness,
  },
};

/** Where a board's pieces are held between builds, and the signal that stops one. @public */
export type BoardBuilding = {
  /** Holds each piece under what it is built from; pieces are shared within one build only when omitted. */
  readonly units?: UnitCache;
  readonly signal?: AbortSignal;
};

/**
 * Builds the geometry of one board, without its materials.
 *
 * @param circuitJson - The settled circuit JSON.
 * @param board - The `pcb_board` to build.
 * @param building - Where the pieces are held, and the signal that stops the work.
 * @returns The board's surfaces, in the converter's scene frame (Y-up millimetres).
 * @public
 */
export const boardSurfacesOf = async (
  circuitJson: ReadonlyArray<{ type: string }>,
  board: { type: string },
  { units = new UnitCache('', Number.POSITIVE_INFINITY), signal }: BoardBuilding = {},
): Promise<BoardSurface[]> => {
  const { getManifoldModule } = await import('@tscircuit/manifold-2d');
  const manifold = await getManifoldModule();
  const { boardSurfaces } = await import('#engine/board-units.js');
  return boardSurfaces(
    {
      manifold,
      createDocument: () => new Document(),
      compact: compactGeometry,
      addLaminate,
      unit: async (kind, inputs, build) => units.unit(kind, inputs, build),
      digest: sha256String,
      signal,
    },
    { circuitJson, board, heights: boardHeights },
  );
};

type SurfaceIdentity = Pick<BoardSurface, 'surface' | 'side' | 'opening'>;

/**
 * The laminate's colour on one side of a board, as linear reflectance, where it shows through an opening. A face with
 * no bare laminate at all is hidden everywhere, and takes the colour of a pad's usual clearance.
 */
const laminateFaceColor = (colors: BoardColors, side: Side | undefined, opening: SurfaceIdentity['opening']): Rgb =>
  laminateInOpening(side === 'bottom' ? colors.bottomMaskColor : colors.maskColor, opening?.width ?? maskExpansion);

/**
 * The surfaces a file of a board has. Where both faces of the laminate show through pad and hole clearances only, the
 * geometry holds them joined as well as apart, and which of the two is drawn is a matter of colour: joined, as one
 * primitive, where the masks of both sides make them one colour.
 *
 * @param surfaces - The board's surfaces.
 * @param board - The `pcb_board`, which says its colours.
 * @returns The surfaces to draw, in order.
 * @public
 */
export const drawnSurfaces = <Surface extends SurfaceIdentity>(
  surfaces: readonly Surface[],
  board: { type: string },
): Surface[] => {
  const joined = surfaces.find(({ surface, side }) => surface === 'laminateFace' && side === undefined);
  if (!joined) {
    return [...surfaces];
  }
  const colors = boardColorsOf(board);
  const bottom = laminateFaceColor(colors, 'bottom', joined.opening);
  const isOneColor = laminateFaceColor(colors, 'top', joined.opening).every((value, index) => value === bottom[index]);
  return surfaces.filter(({ surface, side }) => surface !== 'laminateFace' || (side === undefined) === isOneColor);
};

/** What a surface of the board is, for a reader of the file. @public */
export type BoardSurfaceStyle = {
  readonly material: Material;
  /**
   * Its electrical role and, when it has one, its side, so a reader tells the surfaces apart without reading material
   * names (electronics viewer charter, GLB carrier).
   */
  readonly extras: Readonly<Record<string, string>>;
};

/**
 * Makes a board's materials.
 *
 * @param document - The glTF document they join.
 * @param board - The `pcb_board`, which says its colours.
 * @param options - The pad finish.
 * @returns The style of each surface.
 * @public
 */
export const boardStyles = async (
  document: Document,
  board: { type: string },
  options: BoardPresentationOptions = {},
): Promise<(surface: SurfaceIdentity) => BoardSurfaceStyle> => {
  const { barrelMaterial } = await import('#engine/bore-wall.js');
  const colors = boardLayerColors(board);
  const materials = createMaterials(document, colors, options);
  let plating: Material | undefined;
  return ({ surface, side, opening }) => {
    const extras = (role: 'core' | 'barrel' | 'finish' | 'mask' | 'silkscreen'): Record<string, string> => ({
      tauElectricalRole: role,
      ...(side === undefined ? {} : { tauElectricalSide: side }),
    });
    switch (surface) {
      case 'core': {
        return { material: materials.core, extras: extras('core') };
      }
      case 'laminateFace': {
        const name = ['pcb-laminate-face', side, openingName(opening)].filter(Boolean).join('-');
        const material = document
          .createMaterial(name)
          .setBaseColorFactor([...laminateFaceColor(colors, side, opening), 1])
          .setRoughnessFactor(laminateFaceRoughness)
          .setMetallicFactor(0);
        // The laminate is one body, whichever side of it shows.
        return { material, extras: { tauElectricalRole: 'core' } };
      }
      case 'barrel': {
        plating ??= barrelMaterial(document, materials.finish);
        return { material: plating, extras: extras('barrel') };
      }
      case 'finish': {
        return { material: materials.finish, extras: extras('finish') };
      }
      case 'silkscreen': {
        return { material: materials.silkscreen[side ?? 'top'], extras: extras('silkscreen') };
      }
      // The mask's underside is mask too.
      case 'underside':
      case 'mask': {
        return { material: materials.mask[side ?? 'top'], extras: extras('mask') };
      }
      default: {
        return { material: materials[surface][side ?? 'top'], extras: extras('mask') };
      }
    }
  };
};

/** What tells the wider openings of a side apart in a name; nothing for its clearances. */
const openingName = (opening: SurfaceIdentity['opening']): string | undefined =>
  opening && opening.order > 0 ? `open-${String(opening.order)}` : undefined;

/** What each surface's accessors are called, after its side. */
const surfaceNames: Readonly<Record<BoardSurface['surface'], string>> = {
  core: 'core',
  laminateFace: 'laminate-face',
  barrel: 'barrels',
  finish: 'finish',
  maskOverCopper: 'mask-copper',
  mask: 'mask',
  maskOverHole: 'mask-tent',
  underside: 'mask-underside',
  silkscreen: 'silkscreen',
};

/**
 * Build the layered board for every `pcb_board` in `circuitJson` and return its node, in the
 * converter's scene frame (Y-up millimetres). Returns `undefined` when the circuit has no board.
 *
 * @param document - The glTF document to add the board to.
 * @param circuitJson - The settled circuit JSON.
 * @param options - The pad finish, and where the board's pieces are held.
 * @returns The board node, or `undefined` without a board.
 * @public
 */
export const buildPresentationBoard = async (
  document: Document,
  circuitJson: ReadonlyArray<{ type: string }>,
  options: BoardPresentationOptions & BoardBuilding = {},
): Promise<Node | undefined> => {
  const boards = circuitJson.filter((element) => element.type === 'pcb_board');
  if (boards.length === 0) {
    return undefined;
  }
  const mesh = document.createMesh('pcb');
  const buffer = document.getRoot().listBuffers()[0] ?? document.createBuffer();
  // oxlint-disable-next-line eslint/max-params -- one row per accessor below.
  const accessor = (
    name: string,
    type: 'SCALAR' | 'VEC2' | 'VEC3',
    array: BoardSurface['indices'] | Float32Array<ArrayBuffer>,
  ) => document.createAccessor(name).setType(type).setArray(array).setBuffer(buffer);
  for (const board of boards) {
    // oxlint-disable-next-line no-await-in-loop -- The boards share one engine on one thread.
    const surfaces = await boardSurfacesOf(circuitJson, board, options);
    // oxlint-disable-next-line no-await-in-loop -- As above.
    const styleOf = await boardStyles(document, board, options);
    for (const surface of drawnSurfaces(surfaces, board)) {
      const { positions, normals, coordinates, indices, side, opening } = surface;
      const { material, extras } = styleOf(surface);
      const name = [side, surfaceNames[surface.surface], openingName(opening)].filter(Boolean).join('-');
      const primitive = document
        .createPrimitive()
        .setMaterial(material)
        .setExtras(extras)
        .setAttribute('POSITION', accessor(`${name}-position`, 'VEC3', positions))
        .setAttribute('NORMAL', accessor(`${name}-normal`, 'VEC3', normals))
        .setIndices(accessor(`${name}-index`, 'SCALAR', indices));
      if (coordinates) {
        primitive.setAttribute('TEXCOORD_0', accessor(`${name}-texcoord`, 'VEC2', coordinates));
      }
      mesh.addPrimitive(primitive);
    }
  }
  return document.createNode('pcb').setMesh(mesh);
};
