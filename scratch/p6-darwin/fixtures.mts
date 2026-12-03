/**
 * C6 fixture set and edit scripts (PicoVoxel compute-reuse charter, D5 and RQ6).
 *
 * Each fixture is a tau-examples PicoVoxel example, copied into a scratch project before a run; nothing in Tau is
 * edited. An edit is a parameter change or a source-text replacement. `trace` lists measurement-only replacements
 * applied to the scratch copy in the traced arm: each wraps one feature in `__c6(name, thunk)`, which prints
 * `[c6] <name> <ms>` so the recompute set of a build is observed rather than inferred. Untraced arms run the example's
 * sources byte for byte.
 */
export type SourceEdit = { readonly file: string; readonly from: string; readonly to: string };
export type Edit =
  | { readonly id: string; readonly kind: 'param'; readonly parameters: Record<string, unknown>; readonly why: string }
  | { readonly id: string; readonly kind: 'source'; readonly edits: readonly SourceEdit[]; readonly why: string };

export type Fixture = {
  readonly name: string;
  readonly example: string;
  readonly mainFile: string;
  readonly base: Record<string, unknown>;
  /** (a) parameter edit on a leaf feature; absent when the model has no leaf parameter. */
  readonly leaf?: Edit;
  /** (b) an edit to a feature unrelated to the delivered geometry (or to none of it). */
  readonly unrelated: Edit;
  /** (c) an agent-style source edit, applied with edit_file semantics and evaluated on a fresh document. */
  readonly agent: Edit;
  /** Features the ideal recompute set of each edit contains (by trace name prefix); [] = nothing. */
  readonly ideal: Record<string, readonly string[]>;
  readonly trace: readonly SourceEdit[];
};

const traceHelper = `
function __c6<T>(name: string, thunk: () => T): T {
  const start = performance.now();
  const value = thunk();
  console.log('[c6] ' + name + ' ' + (performance.now() - start).toFixed(2));
  return value;
}
`;
/** Appended to a traced file; a function declaration hoists, so the end of the file is enough. */
export const traceSuffix = traceHelper;
/** Marks each build's start and lane in the trace. */
export const traceMain = { pattern: /(export default function main\([^)]*\)[^{]*\{)/u, insert: "console.log('[c6] main ' + pico.lane);" };

export const fixtures: Record<string, Fixture> = {
  'sphere-minus-beams': {
    name: 'sphere-minus-beams',
    example: 'sphere-minus-beams',
    mainFile: 'main.ts',
    base: { voxelSize: 0.5, radius: 10, boreRadius: 3.5 },
    leaf: {
      id: 'a',
      kind: 'param',
      parameters: { boreRadius: 3 },
      why: 'boreRadius feeds only the three bore beams; the sphere is unchanged.',
    },
    unrelated: {
      id: 'b',
      kind: 'source',
      edits: [{ file: 'main.ts', from: 'export default function main', to: '// Bores along every axis.\nexport default function main' }],
      why: 'A comment-only edit: no feature changes, so the ideal recompute set is empty.',
    },
    agent: {
      id: 'c',
      kind: 'source',
      edits: [
        { file: 'main.ts', from: 'start[axis] = -params.radius * 1.2;', to: 'start[axis] = -params.radius * 0.6;' },
        { file: 'main.ts', from: 'end[axis] = params.radius * 1.2;', to: 'end[axis] = params.radius * 0.6;' },
      ],
      why: 'An agent shortens the bores to blind holes: the beams and the subtract change, the sphere does not.',
    },
    ideal: { a: ['beam', 'subtract'], b: [], c: ['beam', 'subtract'] },
    trace: [
      {
        file: 'main.ts',
        from: "const sphere = pico.createVoxels({ shape: 'sphere', radius: params.radius });",
        to: "const sphere = __c6('sphere', () => pico.createVoxels({ shape: 'sphere', radius: params.radius }));",
      },
      { file: 'main.ts', from: 'return pico.createVoxels({', to: "return __c6('beam ' + axis, () => pico.createVoxels({" },
      { file: 'main.ts', from: '      radius: params.boreRadius,\n    });', to: '      radius: params.boreRadius,\n    }));' },
      {
        file: 'main.ts',
        from: 'return sphere.subtract(beam(0), beam(1), beam(2));',
        to: "const beams = [beam(0), beam(1), beam(2)];\n  return __c6('subtract', () => sphere.subtract(...beams));",
      },
    ],
  },
  'lead-screw-stage': {
    name: 'lead-screw-stage',
    example: 'lead-screw-stage',
    mainFile: 'main.ts',
    base: { voxelSize: 0.75, carriagePosition: 10, lead: 4, travel: 30 },
    leaf: {
      id: 'a',
      kind: 'param',
      parameters: { carriagePosition: 12 },
      why: 'carriagePosition moves the carriage, its three bores and the nut: 2 of 10 delivered parts.',
    },
    unrelated: {
      id: 'b',
      kind: 'param',
      parameters: { lead: 5 },
      why: 'lead feeds only the mechanism coupling; no delivered geometry changes.',
    },
    agent: {
      id: 'c',
      kind: 'source',
      edits: [{ file: 'main.ts', from: 'shape: beam([-11, 6, 13], [-11, 6, 23], 2),', to: 'shape: beam([-11, 6, 13], [-11, 6, 23], 2.5),' }],
      why: 'An agent thickens the handwheel handle: 1 of 10 parts, unrelated to the carriage.',
    },
    ideal: {
      a: ['box [30,-17,7] (carriage)', 'beam [26,*,13] x3 (bores)', 'beam [34,0,13] (nut)', 'subtract carriage', 'subtract nut'],
      b: [],
      c: ['beam [-11,6,13] (handle)'],
    },
    trace: [
      {
        file: 'main.ts',
        from: '  const box = (min: Vec3, max: Vec3) =>\n    BaseBox.fromBounds({ min, max }).voxConstruct(pico);',
        to: "  const box = (min: Vec3, max: Vec3) =>\n    __c6('box ' + JSON.stringify(min), () => BaseBox.fromBounds({ min, max }).voxConstruct(pico));",
      },
      {
        file: 'main.ts',
        from: "  const beam = (start: Vec3, end: Vec3, radius: number) =>\n    pico.createVoxels({ shape: 'beam', start, end, radius });",
        to: "  const beam = (start: Vec3, end: Vec3, radius: number) =>\n    __c6('beam ' + JSON.stringify(start), () => pico.createVoxels({ shape: 'beam', start, end, radius }));",
      },
      {
        file: 'main.ts',
        from: '  const carriage = box([x, -17, 7], [x + 14, 17, 22]).subtract(\n    nearBore,\n    farBore,\n    screwBore,\n  );',
        to: "  const carriageBlank = box([x, -17, 7], [x + 14, 17, 22]);\n  const carriage = __c6('subtract carriage', () => carriageBlank.subtract(nearBore, farBore, screwBore));",
      },
      {
        file: 'main.ts',
        from: '  const nut = beam([x + 4, 0, 13], [x + 10, 0, 13], 4.5).subtract(screwBore);',
        to: "  const nutBlank = beam([x + 4, 0, 13], [x + 10, 0, 13], 4.5);\n  const nut = __c6('subtract nut', () => nutBlank.subtract(screwBore));",
      },
    ],
  },
  'rover-wheel': {
    name: 'rover-wheel',
    example: 'rover-wheel',
    mainFile: 'main.ts',
    base: { voxelSize: 2, random: false, seed: 1 },
    unrelated: {
      id: 'b',
      kind: 'source',
      edits: [{ file: 'wheels.ts', from: 'spiralStruts(pk, ctx, layer(0.05, 0.2), 16, 2.5),', to: 'spiralStruts(pk, ctx, layer(0.05, 0.2), 18, 2.5),' }],
      why: 'An edit inside wheel01, a preset the delivered wheel02 never calls: the ideal recompute set is empty.',
    },
    agent: {
      id: 'c',
      kind: 'source',
      edits: [{ file: 'wheels.ts', from: 'layer(0.6, 0.8), 10, 2)', to: 'layer(0.6, 0.8), 12, 2)' }],
      why: 'An agent changes the hole count of one of wheel02s six layers: one feature and the union change.',
    },
    ideal: { b: [], c: ['rectHoles 0.6-0.8', 'union'] },
    trace: [
      {
        file: 'wheels.ts',
        from: `  const voxTread = new WheelTread(ctx.outerRadiusFrames, treadPattern03).profileVoxels(pk);
  return ctx
    .layerVoxels(pk, 0, 0.02)
    .union(
      rectHoles(pk, ctx, layer(0.02, 0.2), 20, 4),
      rosettaStruts(pk, ctx, layer(0.2, 0.6), 10, 4),
      rectHoles(pk, ctx, layer(0.6, 0.8), 10, 2),
      rosettaStruts(pk, ctx, layer(0.8, 0.9), 50, 2),
      rectHoles(pk, ctx, layer(0.9, 1), 20, 2),
      voxTread,
    );
}

/** Third preset`,
        to: `  const voxTread = __c6('tread', () => new WheelTread(ctx.outerRadiusFrames, treadPattern03).profileVoxels(pk));
  const hub = __c6('layerVoxels 0-0.02', () => ctx.layerVoxels(pk, 0, 0.02));
  const parts = [
    __c6('rectHoles 0.02-0.2', () => rectHoles(pk, ctx, layer(0.02, 0.2), 20, 4)),
    __c6('rosettaStruts 0.2-0.6', () => rosettaStruts(pk, ctx, layer(0.2, 0.6), 10, 4)),
    __c6('rectHoles 0.6-0.8', () => rectHoles(pk, ctx, layer(0.6, 0.8), 10, 2)),
    __c6('rosettaStruts 0.8-0.9', () => rosettaStruts(pk, ctx, layer(0.8, 0.9), 50, 2)),
    __c6('rectHoles 0.9-1', () => rectHoles(pk, ctx, layer(0.9, 1), 20, 2)),
  ];
  return __c6('union', () => hub.union(...parts, voxTread));
}

/** Third preset`,
      },
    ],
  },
};
