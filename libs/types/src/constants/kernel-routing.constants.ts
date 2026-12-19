import { kernelConfigurations } from '#constants/kernel.constants.js';
import type { KernelId } from '#constants/kernel.constants.js';

/*
 * The routing rubric's data (automatic kernel selection blueprint D5): seven narrow rules the working agent obeys,
 * the use-case zones it chooses inside, and the kernels it reaches only by name. Renderings live in
 * `@taucad/chat/prompts` (`kernel-routing.ts`); change the rubric here, never in a rendering. Kernel order and
 * which kernels sit under the selector's More level are layout, not routing.
 */

/**
 * The routing rubric's version (automatic kernel selection blueprint D10). Every kernel-selection telemetry event
 * carries it, so one rubric's override and first-outcome numbers are never read as the next one's. Bump it in the
 * change that edits {@link kernelRoutingCopy}, {@link kernelRoutingRules} or {@link kernelRoutingZones}, and record
 * that change's `EVAL(...)` entry against the new number.
 *
 * @public
 */
export const kernelRoutingRubricVersion = 2;
// EVAL(kernel-routing-rubric-2): pending the AKS-S1 routing eval (`apps/api/app/testing/live/kernel-routing.live.test.ts`)
// on live models, which this change's session could not reach — rubric 1 → 2 adds WGSL (`wgsl`) to the web profile,
// reached only by name like JSCAD (no zone, not an `implicitKernelIds` survivor) while a field cannot export or mesh;
// the plugin and `tau mcp` profiles do not list it (desktop lists it since its kernel validates with the window's Tint,
// FLD-3). Must not regress the development corpus: no write in `wgsl` on any
// case that does not name it, U8, U12 and U13a above all.

/**
 * Model-read routing copy for one kernel, rendered into the routing rubric on every surface (automatic kernel
 * selection blueprint D4). Each field is one line, names no default and states no preference order.
 *
 * Kept out of `kernelConfigurations` so the runtime bundle, which carries the catalog, never carries
 * model-read copy.
 *
 * @public
 */
export type KernelRouting = {
  /** The requests this kernel serves, in the person's terms. */
  readonly useWhen: string;
  /** The requests it cannot serve or another kernel serves without loss. */
  readonly avoidWhen: string;
  /** What must be true before its first evaluation; absent when nothing is needed. */
  readonly prerequisites?: string;
  /** The library a `.ts`, `.js` or `.py` entry imports to bind this kernel; absent when the extension alone binds it. */
  readonly imports?: string;
};

/** Each kernel's routing copy. @public */
export const kernelRoutingCopy = {
  picogk: {
    useWhen:
      'Computational engineering in C#: reusing PicoGK or LEAP 71 code, or a voxel model the browser runs out of memory on',
    avoidWhen: 'STEP or an exact B-rep is needed, or the work can stay in TypeScript in the browser',
    prerequisites: 'The desktop app or the CLI; downloads a .NET runtime once per computer',
  },
  picovoxel: {
    useWhen:
      'Computational engineering (lattices and graded infill, TPMS and gyroid cores, heat exchangers, conformal cooling channels, porous implants) and blended, branching or stylised organic forms',
    avoidWhen:
      'STEP, an exact B-rep or thin precise features are needed; output is a mesh, and time rises as the voxel size shrinks',
    imports: 'picovoxel',
  },
  build123d: {
    useWhen:
      'Python is asked for or Python code is reused; exact B-rep parts and assemblies with labelled topology and STEP',
    avoidWhen: 'Python is not asked for and the work can run in the browser',
    prerequisites: 'The desktop app or the CLI; downloads a native Python runtime once per computer (194 MB)',
    imports: 'build123d',
  },
  smlibpy: {
    useWhen:
      'NURBS B-rep in Python, physical materials, textures and mechanisms, or a project that already imports smlibpy',
    avoidWhen: "build123d's builder mode, joints or STEP labels are needed, or Python is not asked for",
    prerequisites: 'The desktop app or the CLI; downloads a native runtime once per computer',
    imports: 'smlibpy',
  },
  openscad: {
    useWhen:
      'Boxes, cylinders and holes; a script others will adjust; a `.scad` file or a MakerWorld or Thingiverse customiser; a script around an imported mesh',
    avoidWhen: 'STEP, edge fillets or exact mating geometry are needed; output is a mesh',
  },
  replicad: {
    useWhen:
      'Exact B-rep parts and assemblies: edge fillets and chamfers, shells, lofts, sweeps and revolves, standard or toleranced features, fits to bought parts, STEP',
    avoidWhen:
      'Lattices or field-driven geometry, mesh repair, a `.scad` deliverable, or another language is asked for',
    imports: 'replicad',
  },
  manifold: {
    useWhen: 'Repairing, combining or remixing an existing mesh (STL, OBJ, 3MF); fast, robust mesh booleans',
    avoidWhen: 'STEP or exact topology is needed; output is a mesh',
    imports: 'manifold-3d/manifoldCAD',
  },
  zoo: {
    useWhen: 'KCL is asked for, or the request itself describes a large assembly that needs cloud capacity',
    avoidWhen: "Zoo's cloud engine is not available here",
    prerequisites: "Runs on Zoo's cloud engine",
  },
  jscad: {
    useWhen: 'JSCAD is asked for, or existing JSCAD code is reused',
    avoidWhen: 'STEP or an exact B-rep is needed; curves become facets',
    imports: '@jscad/modeling',
  },
  opencascadejs: {
    useWhen: 'An OpenCascade operation replicad lacks, or the direct OCCT API is asked for',
    avoidWhen: 'Replicad covers the operation on the same kernel without manual memory management',
    imports: 'libcascade',
  },
  smlib: {
    useWhen: 'Freeform NURBS surfaces in TypeScript, or SMLib is asked for',
    avoidWhen: 'A plain prismatic part that needs no NURBS surfaces',
    imports: '@classcad/smlibwasm',
  },
  tscircuit: {
    useWhen: 'Circuit boards: schematics, PCB layouts, netlists, BOM and fabrication files',
    avoidWhen: 'Anything that is not electronics; an enclosure for a board is a separate model',
  },
  solidcraft: {
    useWhen: 'SolidCraft or SolidCraft Code is asked for, or an existing SolidCraft TSX part is reused',
    avoidWhen: 'Assemblies, joints or lofts are needed: the beta builds single parts only',
    imports: 'solidcraft',
  },
  wgsl: {
    useWhen:
      'WGSL or WESL is asked for, or a `.wgsl` or `.wesl` field is reused: a signed distance field drawn on the GPU',
    avoidWhen:
      'Any file, print, thumbnail or GeoSpec check is needed: a field does not yet export or mesh, and it draws only on WebGPU',
  },
} as const satisfies Record<KernelId, KernelRouting>;

/** The kernels whose exports include analytic STEP, in catalog order. @public */
export const exactGeometryKernelIds: readonly KernelId[] = /* @__PURE__ */ (() =>
  kernelConfigurations.filter(({ exactGeometry }) => exactGeometry).map(({ id }) => id))();

/**
 * Kernels in no zone: the agent uses them only when the request names them (D5, "JSCAD is reached only by name").
 * WGSL joins them while a field cannot export or mesh, and SolidCraft Code while it is in beta.
 *
 * @public
 */
export const kernelsReachedByNameOnly = ['jscad', 'solidcraft', 'wgsl'] as const satisfies readonly KernelId[];

/**
 * The implicit kernels a rule routes to (signed distance fields, voxelised for evaluation), in catalog order. A kernel
 * reached only by name is no rule's survivor.
 *
 * @public
 */
export const implicitKernelIds: readonly KernelId[] = /* @__PURE__ */ (() => {
  const byNameOnly: ReadonlySet<string> = new Set(kernelsReachedByNameOnly);
  return kernelConfigurations
    .filter(({ id, representation }) => representation === 'implicit' && !byNameOnly.has(id))
    .map(({ id }) => id);
})();

/** @public */
export type KernelRoutingRuleId =
  | 'ownership'
  | 'entitlement'
  | 'explicit-request'
  | 'required-output'
  | 'required-input'
  | 'process'
  | 'representation';

/**
 * One signal of a narrow rule and the kernels that survive it. `kernels` is empty when the survivors are decided at
 * admission (the project's owner, the host's list) or by the request (the kernel it names).
 *
 * @public
 */
export type KernelRoutingOutcome = {
  readonly when: string;
  readonly kernels: readonly KernelId[];
};

/**
 * A tier 1 rule: it removes kernels, and the agent obeys it. Rules apply in array order.
 *
 * @public
 */
export type KernelRoutingRule = {
  readonly id: KernelRoutingRuleId;
  readonly name: string;
  readonly outcomes: readonly KernelRoutingOutcome[];
  /** What the agent does when no survivor is available here. */
  readonly whenUnavailable?: string;
  /** Requests that look like this rule's signal and are not, which stay in the broad zones. */
  readonly doesNotFireOn?: string;
};

/** The use-case families of the use-case landscape, U1 to U13b. @public */
export type KernelRoutingZoneId =
  | 'U1'
  | 'U2'
  | 'U3'
  | 'U4'
  | 'U5'
  | 'U6'
  | 'U7'
  | 'U8'
  | 'U9'
  | 'U10'
  | 'U11'
  | 'U12'
  | 'U13a'
  | 'U13b';

/**
 * `narrow`: a rule fixes the acceptable set. `broad`: every acceptable kernel is a correct answer and the agent
 * chooses on the signals. `none`: no kernel serves the request (tier 3).
 *
 * @public
 */
export type KernelRoutingTier = 'narrow' | 'broad' | 'none';

/** A signal inside a zone that favours some of its acceptable kernels. @public */
export type KernelRoutingPreference = {
  readonly kernels: readonly KernelId[];
  readonly when: string;
  /** The zone's remaining choice when no other signal fires; meaningless, and not rendered, without another signal. */
  readonly otherwise?: true;
};

/**
 * One row of the D5 matrix.
 *
 * @public
 */
export type KernelRoutingZone = {
  readonly id: KernelRoutingZoneId;
  readonly useCase: string;
  readonly tier: KernelRoutingTier;
  /** The narrow rules that fix this zone's set. */
  readonly rules: readonly KernelRoutingRuleId[];
  /** Every kernel that is a correct answer, before the host's list filters it. Empty for tier 3. */
  readonly acceptable: readonly KernelId[];
  readonly preferred: readonly KernelRoutingPreference[];
  /** What the agent states when it chooses in this zone, beyond the kernel and the reason. */
  readonly announce?: string;
};

const exact = exactGeometryKernelIds;
const implicit = implicitKernelIds;

/** The seven narrow rules, in the order they apply (D5 tier 1). @public */
export const kernelRoutingRules = [
  {
    id: 'ownership',
    name: 'Ownership',
    outcomes: [{ when: 'The project has an entry file', kernels: [] }],
  },
  {
    id: 'entitlement',
    name: 'Entitlement',
    outcomes: [{ when: 'Always: only the kernels available here', kernels: [] }],
  },
  {
    id: 'explicit-request',
    name: 'Explicit request',
    outcomes: [
      { when: 'A kernel named in the request', kernels: [] },
      { when: 'Python', kernels: ['build123d', 'smlibpy'] },
      { when: 'C#', kernels: ['picogk'] },
      { when: 'KCL', kernels: ['zoo'] },
      { when: 'A `.scad` file', kernels: ['openscad'] },
    ],
    whenUnavailable: 'Say it is not available here and offer the nearest available kernel.',
  },
  {
    id: 'required-output',
    name: 'Required output',
    outcomes: [
      {
        when: 'STEP or an exact B-rep hand-off; standards-based or toleranced mating geometry (a thread, a gear, an H7 bore)',
        kernels: exact,
      },
      { when: 'A board, schematic, netlist, BOM or fabrication files', kernels: ['tscircuit'] },
      { when: 'A `.scad` file, or a MakerWorld or Thingiverse customiser', kernels: ['openscad'] },
    ],
  },
  {
    id: 'required-input',
    name: 'Required input',
    outcomes: [
      { when: 'An existing mesh to repair, combine or remix', kernels: ['manifold', 'openscad'] },
      { when: 'An existing mesh to offset, hollow or lattice', kernels: implicit },
    ],
  },
  {
    id: 'process',
    name: 'Process',
    outcomes: [
      { when: 'Machining, sheet metal or casting (moulding counts as casting) named in the request', kernels: exact },
    ],
  },
  {
    id: 'representation',
    name: 'Representation',
    outcomes: [
      {
        when: 'Computational engineering: lattices and graded infill, TPMS and gyroid cores, heat exchangers and cold plates, conformal and regenerative cooling channels, porous implants, topology-optimised and lightweighted structures, additive manifolds with blended internal passages',
        kernels: implicit,
      },
    ],
    doesNotFireOn: '"Lightweight" or "organic" alone, a plate of plain holes, a honeycomb drawn as a pattern',
  },
] as const satisfies readonly KernelRoutingRule[];

/** The D5 matrix, by use case. @public */
export const kernelRoutingZones = [
  {
    id: 'U1',
    useCase: 'Everyday functional prints: brackets, mounts, clips, organisers, spare parts',
    tier: 'broad',
    rules: [],
    acceptable: ['openscad', 'replicad', 'build123d'],
    preferred: [
      { kernels: ['openscad'], when: 'boxes, cylinders and holes; a script others will adjust' },
      {
        kernels: ['replicad'],
        when: 'edge fillets or chamfers, shells, snap fits, a fit to a bought part, a likely later STEP',
      },
    ],
  },
  {
    id: 'U2',
    useCase: 'Enclosures and housings',
    tier: 'broad',
    rules: [],
    acceptable: ['replicad', 'openscad', 'build123d'],
    preferred: [
      { kernels: ['replicad'], when: 'shelled walls, filleted corners, bosses, a board or supplier fit' },
      { kernels: ['openscad'], when: 'a plain box and lid' },
    ],
  },
  {
    id: 'U3',
    useCase: 'Standard mechanical components: gears, flanges, shafts, fasteners',
    tier: 'narrow',
    rules: ['required-output'],
    acceptable: ['replicad', 'opencascadejs', 'smlib', 'build123d', 'smlibpy', 'zoo'],
    preferred: [
      { kernels: ['opencascadejs'], when: 'an operation replicad lacks' },
      { kernels: ['smlib', 'smlibpy'], when: 'NURBS surfaces' },
      { kernels: ['build123d'], when: 'Python or existing Python code' },
      { kernels: ['replicad'], when: 'none of those', otherwise: true },
    ],
  },
  {
    id: 'U4',
    useCase: 'Parts for a manufacturing process (machining, sheet metal, casting)',
    tier: 'narrow',
    rules: ['required-output', 'process'],
    acceptable: ['replicad', 'opencascadejs', 'smlib', 'build123d', 'smlibpy', 'zoo'],
    preferred: [
      { kernels: ['opencascadejs'], when: 'an operation replicad lacks' },
      { kernels: ['smlib', 'smlibpy'], when: 'NURBS surfaces' },
      { kernels: ['build123d'], when: 'Python or existing Python code' },
      { kernels: ['replicad'], when: 'none of those', otherwise: true },
    ],
  },
  {
    id: 'U5',
    useCase: 'Assemblies and mechanisms in one domain',
    tier: 'narrow',
    rules: ['required-output'],
    acceptable: ['replicad', 'opencascadejs', 'build123d', 'zoo'],
    preferred: [
      { kernels: ['zoo'], when: 'the request itself describes a large assembly' },
      { kernels: ['build123d'], when: 'Python or existing Python code' },
      { kernels: ['replicad'], when: 'none of those', otherwise: true },
    ],
  },
  {
    id: 'U6',
    useCase: 'Product and consumer forms',
    tier: 'broad',
    rules: [],
    acceptable: ['replicad', 'smlib', 'build123d', 'smlibpy', 'picovoxel'],
    preferred: [
      { kernels: ['replicad'], when: 'lofts, sweeps, revolves, STEP for tooling' },
      { kernels: ['smlib'], when: 'freeform NURBS surfaces' },
      { kernels: ['picovoxel'], when: 'blended or variable-wall forms made by printing' },
    ],
  },
  {
    id: 'U7',
    useCase: 'Organic and decorative forms',
    tier: 'broad',
    rules: [],
    acceptable: ['picovoxel', 'picogk', 'replicad', 'openscad'],
    preferred: [
      { kernels: ['picovoxel', 'picogk'], when: 'blended, branching, thickened, textured or bio-inspired forms' },
      { kernels: ['replicad'], when: 'a clean revolve or loft, or STEP' },
      { kernels: ['openscad'], when: 'geometric patterns, text, polyhedra' },
    ],
  },
  {
    id: 'U8',
    useCase: 'Computational engineering',
    tier: 'narrow',
    rules: ['representation'],
    acceptable: ['picovoxel', 'picogk'],
    preferred: [
      { kernels: ['picovoxel'], when: 'the work is in the browser, or in TypeScript' },
      {
        kernels: ['picogk'],
        when: 'on desktop, and C# is asked for, PicoGK or LEAP 71 C# code is reused, or the browser runs out of memory (`PICO_OUT_OF_MEMORY`)',
      },
    ],
    announce:
      'Model the whole additive part, ports, flanges and bosses included, in the voxel model. Say the output is a mesh (STL, GLB) with no STEP, and that the voxel size sets the thinnest wall. Ask when the request also needs STEP or a machined interface.',
  },
  {
    id: 'U9',
    useCase: 'Electronics',
    tier: 'narrow',
    rules: ['required-output'],
    acceptable: ['tscircuit'],
    preferred: [],
    announce: 'A board with an enclosure is two models: build the one asked for and name the other.',
  },
  {
    id: 'U10',
    useCase: 'Architectural elements, furniture, flat stock',
    tier: 'broad',
    rules: [],
    acceptable: ['replicad', 'openscad', 'build123d'],
    preferred: [
      { kernels: ['replicad'], when: 'dimensioned joinery and panels' },
      { kernels: ['openscad'], when: 'a scale or massing model' },
    ],
  },
  {
    id: 'U11',
    useCase: 'Teaching and simple shapes',
    tier: 'broad',
    rules: [],
    acceptable: ['openscad', 'replicad'],
    preferred: [
      { kernels: ['openscad'], when: 'the shortest readable script' },
      { kernels: ['replicad'], when: 'a lesson on sketches, fillets or STEP' },
    ],
    announce: 'A lesson about one kernel uses that kernel.',
  },
  {
    id: 'U12',
    useCase: 'From an existing mesh',
    tier: 'narrow',
    rules: ['required-input'],
    acceptable: ['manifold', 'openscad', 'picovoxel', 'picogk'],
    preferred: [
      { kernels: ['manifold'], when: 'repair and booleans' },
      { kernels: ['openscad'], when: 'a script around an imported mesh' },
      { kernels: ['picovoxel', 'picogk'], when: 'offset, hollow or lattice the mesh' },
    ],
  },
  {
    id: 'U13a',
    useCase: 'Stylised characters and figurines: mascots, chess pieces, low-detail creatures',
    tier: 'broad',
    rules: [],
    acceptable: ['picovoxel', 'picogk'],
    preferred: [{ kernels: ['picovoxel', 'picogk'], when: 'blended SDF shapes give one watertight printable body' }],
    announce: 'Say the result is stylised.',
  },
  {
    id: 'U13b',
    useCase:
      'Realistic sculpts (likeness, fine anatomy, hair, cloth), textured game assets, sculpted jewellery; BIM and IFC models',
    tier: 'none',
    rules: [],
    acceptable: [],
    preferred: [],
    announce:
      'Say so in a sentence, offer the nearest thing Tau can build (a stylised version, single architectural elements) and wait for a yes.',
  },
] as const satisfies readonly KernelRoutingZone[];
