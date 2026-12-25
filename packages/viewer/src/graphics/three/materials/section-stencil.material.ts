/* oxlint-disable eslint/no-bitwise -- Stencil references and masks are bit fields. */
import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import type { ResolvedGraphicsBackend } from '#graphics/graphics-settings.js';
import { applySectionCapDepthState } from '#graphics/three/materials/section-cap-depth-state.js';

/**
 * The stencil byte of a section-cap pass. One piece is drawn at a time, from a byte it zeroes first.
 *
 * - `count`: how many times a source's surface behind a pixel enters minus leaves the solid, modulo 16.
 * - `ownerSeen`: a source of the current owner is inside the solid at the pixel's cap point.
 * - `previousSeen`: a source of an earlier owner is.
 * - `overlap`: a source of this owner is, too.
 * - `visible`: a cap of this piece is in front at the pixel.
 */
export const sectionStencilBits = {
  count: 0x0f,
  ownerSeen: 0x10,
  previousSeen: 0x20,
  overlap: 0x40,
  visible: 0x80,
  all: 0xff,
} as const;

/**
 * The stencil passes, in the order one piece draws them:
 *
 * - `clear-all`: zeroes the byte over the piece's exit planes, where every later pass of the piece reads it.
 * - `count-back`, `count-front`: the source's surfaces under the piece's exit clip, with no depth test, add one for each
 *   back face and take one for each front face, so the count is how many solids hold the pixel's cap point.
 * - `count-parity`: instead of a source's surfaces, fans over the closed loops its per-loop slice found on the face,
 *   with no depth test, flip the count's lowest bit, so the count is odd exactly inside the loops (even-odd).
 * - `count-past`, `count-before`: instead of a source's meshes, for a surface traced on proxies, whose faces share no
 *   triangle edge: a fragment for an odd number of crossings flips bit 0 past the piece's exit, and bit 1 between the exit
 *   and the eye. A closed solid holds the cap point where both are odd. Where they disagree the ray slipped through the
 *   joint of two faces, or met both.
 * - `agree-raise`, `agree-lower`: make both odd (3) a verdict (12), so the lowest two bits are left where the counts
 *   disagree.
 * - `recount-past`, `recount-before`: there alone, count a second ray beside the first into bits 2 and 3.
 * - `settle-tie`: where the second ray's disagree as the first's did, both rays have the same past the cut: that is what
 *   holds the cap point, so two odd are a verdict, too.
 * - `settle-both`: keeps the count where the first ray's two were odd, or the second's where the first's disagreed.
 * - `settle-past`: keeps it by the first bit alone, for an eye that may itself be inside the solid.
 * - `mark-overlap`: where the count is non-zero and an earlier owner's source held the point, sets `overlap`.
 * - `cap`: the source's tint where the count is non-zero and the cap wins the depth test; sets `visible` and
 *   `ownerSeen`.
 * - `clear-count`: zeroes the count over the source's exit planes.
 * - `promote-owner`: turns the finished owner's `ownerSeen` into `previousSeen`.
 * - `overlap-cap`: the overlap colour where the cap is visible and overlaps, without a depth test.
 */
export type SectionStencilPass =
  | 'count-back'
  | 'count-front'
  | 'count-parity'
  | 'count-past'
  | 'count-before'
  | 'agree-raise'
  | 'agree-lower'
  | 'recount-past'
  | 'recount-before'
  | 'settle-tie'
  | 'settle-both'
  | 'settle-past'
  | 'mark-overlap'
  | 'cap'
  | 'clear-count'
  | 'promote-owner'
  | 'overlap-cap'
  | 'clear-all';

type StencilState = Readonly<{
  func: THREE.StencilFunc;
  ref: number;
  funcMask: number;
  writeMask: number;
  fail: THREE.StencilOp;
  zFail: THREE.StencilOp;
  zPass: THREE.StencilOp;
}>;

const keep = THREE.KeepStencilOp;
const replace = THREE.ReplaceStencilOp;
const zero = THREE.ZeroStencilOp;
const { count, ownerSeen, previousSeen, overlap, visible, all } = sectionStencilBits;

const inverting = (bit: number): StencilState => ({
  func: THREE.AlwaysStencilFunc,
  ref: 0,
  funcMask: all,
  writeMask: bit,
  fail: THREE.InvertStencilOp,
  zFail: THREE.InvertStencilOp,
  zPass: THREE.InvertStencilOp,
});

/** Zeroes the count where the compare fails. */
const settling = { writeMask: count, fail: zero, zFail: keep, zPass: keep } as const;

/*
 * A compare passes when `ref & funcMask` OP `stencil & funcMask`, on both backends. A replace writes `ref` under
 * `writeMask`, so one ref both tests and writes.
 */
const stencilStates: Readonly<Record<SectionStencilPass, StencilState>> = {
  'count-back': {
    func: THREE.AlwaysStencilFunc,
    ref: 0,
    funcMask: all,
    writeMask: count,
    fail: THREE.IncrementWrapStencilOp,
    zFail: THREE.IncrementWrapStencilOp,
    zPass: THREE.IncrementWrapStencilOp,
  },
  'count-front': {
    func: THREE.AlwaysStencilFunc,
    ref: 0,
    funcMask: all,
    writeMask: count,
    fail: THREE.DecrementWrapStencilOp,
    zFail: THREE.DecrementWrapStencilOp,
    zPass: THREE.DecrementWrapStencilOp,
  },
  'count-parity': inverting(0x01),
  'count-past': inverting(0x01),
  'count-before': inverting(0x02),
  // Against the whole count, so where the polygons of a wedge's two faces overlap the second changes nothing.
  'agree-raise': { ...inverting(0x0c), func: THREE.EqualStencilFunc, ref: 0x03, funcMask: count, fail: keep },
  'agree-lower': {
    func: THREE.EqualStencilFunc,
    ref: count,
    funcMask: count,
    writeMask: 0x03,
    fail: keep,
    zFail: zero,
    zPass: zero,
  },
  // 0 ≠ the lowest two bits: the counts disagree.
  'recount-past': { ...inverting(0x04), func: THREE.NotEqualStencilFunc, funcMask: 0x03, fail: keep },
  'recount-before': { ...inverting(0x08), func: THREE.NotEqualStencilFunc, funcMask: 0x03, fail: keep },
  // 5: past the cut both rays are odd, and before it neither. It becomes 13; where polygons overlap the second adds nothing.
  'settle-tie': { ...inverting(0x08), func: THREE.EqualStencilFunc, ref: 0x05, funcMask: count, fail: keep },
  // 12 ≤ the count: 12 is the first ray's verdict, 13 and 14 the second's.
  'settle-both': { ...settling, func: THREE.LessEqualStencilFunc, ref: 0x0c, funcMask: count },
  'settle-past': { ...settling, func: THREE.EqualStencilFunc, ref: 0x01, funcMask: 0x01 },
  // `previousSeen` < the masked byte: `previousSeen` is set and the count is non-zero.
  'mark-overlap': {
    func: THREE.LessStencilFunc,
    ref: previousSeen | overlap,
    funcMask: previousSeen | count,
    writeMask: overlap,
    fail: keep,
    zFail: replace,
    zPass: replace,
  },
  // 0 ≠ the count.
  cap: {
    func: THREE.NotEqualStencilFunc,
    ref: visible | ownerSeen,
    funcMask: count,
    writeMask: visible | ownerSeen,
    fail: keep,
    zFail: keep,
    zPass: replace,
  },
  'clear-count': {
    func: THREE.AlwaysStencilFunc,
    ref: 0,
    funcMask: all,
    writeMask: count,
    fail: zero,
    zFail: zero,
    zPass: zero,
  },
  // 0 ≠ `ownerSeen`; writes `previousSeen` and clears `ownerSeen`.
  'promote-owner': {
    func: THREE.NotEqualStencilFunc,
    ref: previousSeen,
    funcMask: ownerSeen,
    writeMask: previousSeen | ownerSeen,
    fail: keep,
    zFail: replace,
    zPass: replace,
  },
  'overlap-cap': {
    func: THREE.EqualStencilFunc,
    ref: visible | overlap,
    funcMask: visible | overlap,
    writeMask: 0,
    fail: keep,
    zFail: keep,
    zPass: keep,
  },
  'clear-all': {
    func: THREE.AlwaysStencilFunc,
    ref: 0,
    funcMask: all,
    writeMask: all,
    fail: zero,
    zFail: zero,
    zPass: zero,
  },
};

const applyStencilState = (material: THREE.Material, pass: SectionStencilPass): void => {
  const state = stencilStates[pass];
  material.stencilWrite = true;
  material.stencilFunc = state.func;
  material.stencilRef = state.ref;
  material.stencilFuncMask = state.funcMask;
  material.stencilWriteMask = state.writeMask;
  material.stencilFail = state.fail;
  material.stencilZFail = state.zFail;
  material.stencilZPass = state.zPass;
};

/**
 * A pass that writes only the stencil: a count over a source's own surfaces or its per-loop fans, or a mark, promotion
 * or clear over cap polygons. It never tests or writes depth or colour.
 */
export const createSectionStencilMaterial = (
  backend: ResolvedGraphicsBackend,
  pass: Exclude<SectionStencilPass, 'cap' | 'overlap-cap'>,
): THREE.Material => {
  const parameters = {
    name: `TauSectionStencil:${pass}`,
    side: pass === 'count-back' ? THREE.BackSide : pass === 'count-front' ? THREE.FrontSide : THREE.DoubleSide,
    colorWrite: false,
    depthTest: false,
    depthWrite: false,
    transparent: false,
    toneMapped: false,
    fog: false,
  } satisfies THREE.MeshBasicMaterialParameters;
  const material =
    backend === 'webgpu' ? new MeshBasicNodeMaterial(parameters) : new THREE.MeshBasicMaterial(parameters);
  applyStencilState(material, pass);
  return material;
};

/** Turns a surface's own count material into its stencil pass: it writes nothing else. */
export const applySectionCountPass = (
  material: THREE.Material,
  pass: Extract<SectionStencilPass, `${'count' | 'recount'}-${'past' | 'before'}`>,
): void => {
  material.colorWrite = false;
  material.depthTest = false;
  material.depthWrite = false;
  material.toneMapped = false;
  applyStencilState(material, pass);
};

/**
 * Turns a section-cap colour material into the `cap` pass, an opaque depth writer with the shared surface bias, or
 * the `overlap-cap` pass, which draws only where a cap of the piece is visible and so needs no depth test.
 */
export const applySectionCapStencilPass = (
  material: THREE.Material,
  backend: ResolvedGraphicsBackend,
  pass: Extract<SectionStencilPass, 'cap' | 'overlap-cap'>,
): void => {
  material.toneMapped = false;
  if (pass === 'cap') {
    applySectionCapDepthState(material, backend);
  } else {
    material.transparent = false;
    material.depthTest = false;
    material.depthWrite = false;
  }
  applyStencilState(material, pass);
  material.needsUpdate = true;
};
