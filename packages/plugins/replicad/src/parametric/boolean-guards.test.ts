// @vitest-environment node
/**
 * Boolean separation guards against the real kernel (charter W34a). A parameter the lift calls `exact` across a fuse or
 * a cut must draw what a fresh build draws wherever its guards pass, and the collisions of the example models, where
 * two faces that were apart meet, must never reach the program lane.
 */
import { checkArrivedTable } from '@taucad/brep-lift-core/check';
import { readFaceTable, readParametricArtifact } from '@taucad/brep-table-core';
import type { ParametricArtifact, TracedArtifact } from '@taucad/brep-table-core';
import { esbuildBundler } from '@taucad/esbuild';
import { createRuntimeClient } from '@taucad/runtime/client';
import { fromMemoryFs } from '@taucad/runtime/filesystem';
import { inProcessTransport } from '@taucad/runtime/transport/in-process';
import { defineRuntime } from '@taucad/runtime/worker';
import { planPreview } from '@taucad/scalar-core';
import { afterAll, describe, expect, it, vi } from 'vitest';

import { replicadKernel } from '#replicad.kernel.js';
import { exampleFiles } from '#tracer/trace.test-utils.js';

vi.setConfig({ testTimeout: 600_000 });

const examples = ['table', 'lego', 'simple-tray', 'ibeam', 'pot-plant'] as const;
type Example = (typeof examples)[number];
/** A block with a round end, and a plate with a round notch: a corner of each tool lies on the chord of the arc. */
const roundEnd = `draw([0, -5]).hLine(10).vLine(10).hLine(-10).tangentArc(0, -10).close().sketchOnPlane().extrude(10)`;
const notch = `draw([-12, -12]).hLine(24).vLine(7).hLine(-6).tangentArc(0, 10).hLine(6).vLine(7).hLine(-24).close()
  .sketchOnPlane().extrude(10)`;
/** A leaf, whose outline has corners where two arcs meet, on a plate. */
const leaf = `draw([0, 0]).line(10, -5).tangentArc(8, 8).closeWithMirror().sketchOnPlane().extrude(5)`;
/** An outline whose arc ends straight up at (30, 10): the line after it turns left, or right past `x` = 30. */
const turning = `draw([0, 0]).hLine(20).tangentArc(10, 10).lineTo([p.x + 22, 25]).hLineTo(0).close()`;
/** A plate with a slot from the top, whose floor leaves the plate through its lower side past `x` = 12. */
const slotted = `draw([20, 0]).hLine(40).vLine(20).hLine(-15).vLine(-8 - p.x).hLine(-10).vLineTo(20).hLineTo(20).close()`;
/** Two of its sides cross. */
const bowTie = `draw([0, 0]).hLine(p.x + 30).lineTo([4, 20]).hLineTo(26).close()`;
const moved: Record<string, string> = {
  'leaf-fuse.ts': `drawRectangle(200, 200).sketchOnPlane().extrude(10).fuse(${leaf}.translate([p.x, 0, 10]))`,
  'leaf-cut.ts': `drawRectangle(200, 200).sketchOnPlane().extrude(10).cut(${leaf}.translate([p.x, 0, 6]))`,
  'leaf-drawn.ts': leaf.replace('[0, 0]', '[p.x, 0]'),
  'turning.ts': `${turning}.sketchOnPlane().extrude(5)`,
  'turning-revolved.ts': `${turning.replace('[0, 0]', '[5, 0]').replace('hLineTo(0)', 'hLineTo(5)')}
    .sketchOnPlane('XZ').revolve()`,
  'turning-shell.ts': `${turning}.sketchOnPlane().extrude(8).shell(1, (f) => f.inPlane('XY', 8))`,
  // The kernel's shell leaves this one whole, outwards round a corner that turns in.
  'unshelled.ts': `draw([0, 0]).hLine(40).vLine(5).hLine(-35).vLine(25).hLine(-5).close().sketchOnPlane().extrude(20)
    .shell(p.x - 1, (f) => f.inPlane('XY', 20))`,
  // Below 0.16 mm the kernel's shell loses the corner at (20, 0), which turns by 3.5 degrees.
  'thin-shell.ts': `draw([0, 0]).hLine(20).line(20, 1.22).vLineTo(30).hLineTo(0).close().sketchOnPlane().extrude(8)
    .shell(1 - p.x, (f) => f.inPlane('XY', 8))`,
  'thin-shell-base.ts': `draw([0, 0]).hLine(20).line(20, 1.22).vLineTo(30).hLineTo(0).close().sketchOnPlane()
    .extrude(8).shell(p.x + 0.1, (f) => f.inPlane('XY', 8))`,
  // Walls of 5 mm in a box 4 mm high: the kernel leaves it whole until there is room for a floor and a hollow.
  'filled-tray.ts': `drawRectangle(80, 50).sketchOnPlane().extrude(p.x + 4).shell(5, (f) => f.inPlane('XY', p.x + 4))`,
  // The arm is 1.5 mm wide, less than its two walls.
  'filled-arm.ts': `draw([0, 0]).hLine(20).vLine(8).hLine(10).vLine(p.x + 1.5).hLine(-10).vLineTo(20).hLineTo(0).close()
    .sketchOnPlane().extrude(8).shell(1, (f) => f.inPlane('XY', 8))`,
  // The two sides of the hollow cross above its floor at the base, and the kernel makes the floor twice.
  'crossed-hollow.ts': `draw([11, 0]).hLine(p.x + 7).lineTo([20, 20]).hLineTo(1).close().sketchOnPlane('XZ').revolve()
    .shell(5, (f) => f.inPlane('XY', 20))`,
  'fillet-slight.ts': `draw([10, 0]).hLine(8).lineTo([30, 6 - p.x]).vLineTo(24).hLineTo(10).close()
    .sketchOnPlane('XZ').revolve().fillet(0.4, (e) => e.inPlane('XY', 0))`,
  'fillet-slight-base.ts': `draw([10, 0]).hLine(8).lineTo([30, p.x + 0.5]).vLineTo(24).hLineTo(10).close()
    .sketchOnPlane('XZ').revolve().fillet(0.4, (e) => e.inPlane('XY', 0))`,
  'tray-twice.ts': `((tray) => [tray, tray.clone()])(drawRectangle(p.x + 40, 30).sketchOnPlane().extrude(10)
    .shell(2, (f) => f.inPlane('XY', 10)))`,
  'slot.ts': `${slotted}.sketchOnPlane().extrude(8)`,
  'arc-shell.ts': `draw([16, -16]).line(-8, 28).tangentArc(-16, -24 - p.x).tangentArc(16, -4).close().sketchOnPlane()
    .extrude(8).shell(1, (f) => f.inPlane('XY', 8))`,
  'slot-revolved.ts': `${slotted}.sketchOnPlane('XZ').revolve()`,
  'bow-tie.ts': `${bowTie}.sketchOnPlane().extrude(8)`,
  'bow-tie-shell.ts': `${bowTie}.sketchOnPlane().extrude(8).shell(1, (f) => f.inPlane('XY', 8))`,
  // Level at `x` = 4: past it the cone's outside points down.
  'sloped-top.ts': `draw([10, 0]).hLine(10).vLine(10).lineTo([10, 14 - p.x]).close().sketchOnPlane('XZ').revolve()`,
  // Its corner passes over the side opposite at `x` = 20: past it the outline runs the other way round.
  'triangle.ts': `draw([0, 0]).hLine(30).lineTo([12, 20 - p.x]).close().sketchOnPlane().extrude(5)`,
  // Its arc grows past straight up between `x` = 0 and 1: its highest point is then no end of it.
  'grown-arc.ts': `draw([-12, 3]).lineTo([-6, -6]).tangentArc(p.x + 6, 3).tangentArc(-12, 9).close().sketchOnPlane()
    .extrude(5)`,
  // A half circle about (12, `x` / 2 + 3): past `x` = 18 its radius is over its centre's distance from the axis.
  'ring.ts': `draw([4, 0]).hLine(8).tangentArc(0, p.x + 6).hLineTo(4).close().sketchOnPlane('XZ').revolve()`,
  // The same radius over that distance is a torus to the kernel where a fillet makes it.
  'ring-fillet.ts': `draw([0, 0]).hLine(8).vLine(12).hLine(-8).close().sketchOnPlane('XZ').revolve()
    .fillet(p.x + 2, (e) => e.inPlane('XY', 12))`,
  // Its arc is tangent to its line at `x` = 0 alone: just off it a point near the corner is on both, within a hair.
  'tangent.ts': `draw([7, 0]).hLine(11).tangentArc(p.x, 10).hLineTo(2).close().sketchOnPlane('XZ').revolve()`,
  'tangent-height.ts': `draw([7, 0]).hLine(11).tangentArc(0, p.x + 10).hLineTo(2).close().sketchOnPlane('XZ').revolve()`,
  'back-on-itself.ts': `draw([-20, -10]).hLine(40).vLine(20).hLine(-42).hLine(2).close().sketchOnPlane().extrude(10)
    .cut(drawRectangle(4, 4).sketchOnPlane().extrude(8).translate([p.x - 20, 0, 7]))`,
  // The plane of the finder leaves the top at a height of 1.
  'finder-max.ts': `drawRectangle(40, 30).sketchOnPlane().extrude(p.x + 10)
    .shell(0.2, (f) => f.inPlane('XY', Math.max(p.x + 10, 1)))`,
  // The tops of two parts are one plane down to a height of 1.
  'level-parts.ts': `[drawRectangle(10, 10).sketchOnPlane().extrude(Math.max(p.x + 10, 1)),
    drawRectangle(40, 30).sketchOnPlane().extrude(p.x + 10)]`,
  // The kernel finds a circle where its first point is in the plane.
  'across-circle.ts': `draw([0, 0]).hLine(p.x + 12).vLine(10).hLineTo(8).vLine(10).hLineTo(0).close()
    .sketchOnPlane('XZ').revolve().fillet(0.7, (e) => e.inPlane('YZ', 12))`,
  // The slot's floor rises to the box of the finder, and its side comes to the blend of the block's.
  'fillet-box.ts': `drawRectangle(60, 40).sketchOnPlane().extrude(20)
    .cut(drawRectangle(8, 90).sketchOnPlane().extrude(30).translate([p.y, 0, p.x + 10]))
    .fillet(1, (e) => e.inBox([-90, -90, 15], [90, 90, 30]))`,
  // The kernel does not find an edge that is in the box by less than a thousandth.
  'box-depth.ts': `drawRectangle(60, 40).sketchOnPlane().extrude(20)
    .fillet(1, (e) => e.inBox([-90, -90, p.x + 15], [90, 90, 30]))`,
  'box-depth-across.ts': `drawRectangle(60, 40).sketchOnPlane().extrude(20)
    .fillet(1, (e) => e.inBox([-90, -90, 15], [35 - p.x, 90, 30]))`,
  'box-depth-revolved.ts': `draw([10, 0]).hLine(20).vLine(20).hLine(-20).close().sketchOnPlane('XZ').revolve()
    .fillet(1, (e) => e.inBox([-90, -90, p.x + 15], [90, 90, 30]))`,
  'slight-round.ts': `drawRoundedRectangle(40, 30, 4 - p.x).sketchOnPlane().extrude(10)`,
  'slight-hole.ts': `drawRectangle(20, 20).sketchOnPlane().extrude(5).cut(drawCircle(4 - p.x).sketchOnPlane().extrude(5))`,
  'slight-side.ts': `draw([0, 0]).hLine(40).vLine(20).hLine(p.x - 5).lineTo([0, 5]).close().sketchOnPlane().extrude(10)`,
  // The boss gets lower than its blend.
  'fillet-side.ts': `drawRectangle(60, 40).sketchOnPlane().extrude(20)
    .fuse(drawCircle(5).sketchOnPlane().extrude(p.x + 8).translate([p.y + 5, 0, 20]))
    .fillet(0.5, (e) => e.inPlane('XY', p.x + 28))`,
  // The kernel's own edge up the hollow is asked about too, at its middle.
  'fillet-when.ts': `drawCircle(30).sketchOnPlane().extrude(20)
    .cut(drawCircle(p.y + 12).sketchOnPlane().extrude(30).translate([0, 0, p.x + 9]))
    .fillet(1, (e) => e.when(({ element }) => element.pointAt(0.5).z > 16))`,
  // What a test asks of an edge, where the kernel's middle and the program's may differ in their last bits.
  ...Object.fromEntries(
    Object.entries({
      'when-radius.ts': 'Math.hypot(element.pointAt(0.5).x, element.pointAt(0.5).y) > p.y + 29',
      'when-point.ts': 'element.pointAt(0.5).z > 20 && element.pointAt(0.5).z + element.pointAt(0).z > 49 - p.x',
      'when-times.ts': '(element.pointAt(0.5).z - p.x - 25) * 1e12 < 1',
      'when-times-hypot.ts': 'element.pointAt(0.5).z + (Math.hypot(p.x + 3, 4) - 5) * 1e14 < 1e4',
      'when-rest.ts': 'element.pointAt(0.5).z % 10 < 8',
      'when-angle.ts': 'Math.atan2(element.pointAt(0.5).y + p.x + 1, element.pointAt(0.5).x - 90) > 0',
    }).map(([name, test]) => [
      name,
      `drawCircle(p.y + 30).sketchOnPlane().extrude(p.x + 25).cut(drawCircle(10).sketchOnPlane().extrude(99))
        .fillet(1, (e) => e.when(({ element }) => ${test}))`,
    ]),
  ),
  // What a test keeps from the edge asked about before: a number of that edge, never one of this.
  ...Object.fromEntries(
    Object.entries({
      'when-low.ts': ['let low = 99;', 'low = Math.min(low, m.z); return m.z - low < 26;'],
      'when-last.ts': ['let last = 0;', 'const ok = Math.abs(m.z - last) < 27; last = m.z; return ok && m.z > 1;'],
      'when-kept.ts': ['let last;', 'const ok = !last || m.z - last.z < 26; last = m; return ok;'],
      'when-limit.ts': ['let last = 0;', 'const ok = m.z - last < p.y + 26; last = m.z; return ok;'],
      'when-length.ts': [
        'let last = 0;',
        'const ok = m.z + element.length - last < 215; last = element.length; return ok;',
      ],
    }).map(([name, [state, body]]) => [
      name,
      `drawCircle(30).sketchOnPlane().extrude(p.x + 25).cut(drawCircle(10).sketchOnPlane().extrude(99).translate([0, 0, 5]))
        .fillet(1, (e) => { ${state} return e.when(({ element }) => { const m = element.pointAt(0.5); ${body} }); })`,
    ]),
  ),
  // Cylinders along the edges, and a sphere at each corner.
  'fillet-all.ts': `drawRectangle(p.x + 40, 30).sketchOnPlane().extrude(p.y + 20).fillet(2)`,
  'fillet-twice.ts': `drawRectangle(p.x + 40, 30).sketchOnPlane().extrude(20).fillet(1, (e) => e.inPlane('XY', 20))
    .fillet(1, (e) => e.inPlane('XY', 0))`,
  'fillet-shell.ts': `drawRectangle(p.x + 40, 30).sketchOnPlane().extrude(20).fillet(3, (e) => e.inDirection('Z'))
    .shell(1, (f) => f.inPlane('XY', 20))`,
  // Nothing says where the middle of a straight edge is.
  'fillet-when-box.ts': `drawRectangle(p.x + 40, 30).sketchOnPlane().extrude(20)
    .fillet(1, (e) => e.when(({ element }) => element.pointAt(0.5).z > p.y + 19))`,
  'nothing-left.ts': `drawRectangle(4, 4).sketchOnPlane().extrude(5)
    .cut(drawRectangle(8, 8).sketchOnPlane().extrude(9).translate([p.x, 0, -2]))`,
  // Polygons, arcs through a point, and arcs that go on from the line before.
  'polygon.ts': `drawPolysides(p.x + 10, 6).sketchOnPlane().extrude(20)`,
  'sagitta.ts': `draw([0, 0]).hLine(20).vSagittaArc(20, p.x - 4).hLine(-20).close().sketchOnPlane().extrude(5)`,
  'three-points.ts': `draw([0, 0]).hLine(20).threePointsArcTo([0, 12], [p.x + 14, 11]).close().sketchOnPlane().extrude(5)`,
  'tangent-to.ts': `draw([0, 0]).hLine(p.x + 20).tangentArcTo([p.x + 26, 7]).lineTo([0, 30]).close().sketchOnPlane()
    .extrude(5)`,
  'dome.ts': `draw([0, 0]).hLine(p.x + 9).vLine(4).threePointsArcTo([0, p.x + 13],
    [(p.x + 9) * Math.SQRT1_2, 4 + (p.x + 9) * Math.SQRT1_2]).close().sketchOnPlane('XZ').revolve()`,
  // Drawings scaled, mirrored in a line, and with a hole.
  'scaled.ts': `drawRoundedRectangle(20, 10, 2).scale(p.x + 2, [1, 0]).sketchOnPlane().extrude(5)`,
  'line-mirror.ts': `((half) => half.fuse(half.mirror([0, 1], [0, 0], 'plane')))(draw([0, 0]).hLine(p.x + 10).vLine(5)
    .hLineTo(0).close()).sketchOnPlane().extrude(4)`,
  'drawn-hole.ts': `drawRectangle(40, 40).cut(drawCircle(p.x + 5)).sketchOnPlane().extrude(8)`,
  // Turned about another axis, a side drawn by its poles, and the two together.
  'turned-about-x.ts': `draw([0, 5]).hLine(p.x + 20).lineTo([p.x + 26, 9]).vLine(4).hLineTo(0).close().sketchOnPlane('XY')
    .revolve([1, 0, 0])`,
  'poles.ts': `draw().movePointerTo([0, 0]).hLine(20).cubicBezierCurveTo([0, 12], [p.x + 24, 9], [6, 20]).close()
    .sketchOnPlane().extrude(5)`,
  // Solids made whole, turned, mirrored, and side by side in one shape.
  'ball.ts': `makeSphere(p.x + 8)`,
  'box.ts': `makeBox([0, 3, 0], [p.x + 10, -20, 30])`,
  'turned-hole.ts': `drawRectangle(60, 40).sketchOnPlane().extrude(20).cut(drawCircle(4).sketchOnPlane().extrude(90)
    .rotate(90, [0, 0, 5], [1, 0, 0]).translate([p.x, 50, 5]))`,
  'solid-mirror.ts': `draw([5, 0]).hLine(20).line(4, 9).tangentArc(-9, 3).close().sketchOnPlane().extrude(p.x + 6)
    .mirror('YZ', [p.x, 0, 0])`,
  'side-by-side.ts': `makeCompound([makeBox([0, 0, 0], [5, 5, p.x + 5]), makeBox([20, 0, 0], [25, 5, 9])])`,
  'holes.ts': `drawRectangle(60, 40).sketchOnPlane().extrude(8).cutAll([-20, p.x, 20].map((x) =>
    drawCircle(3).sketchOnPlane().extrude(20).translate([x, 0, -5])))`,
  // Two posts end on one plane at the base alone, far from one another.
  'posts.ts': `drawRectangle(60, 40).sketchOnPlane().extrude(8)
    .fuse(drawRectangle(6, 6).sketchOnPlane().extrude(20).translate([-20, 0, 0]))
    .fuse(drawRectangle(6, 6).sketchOnPlane().extrude(p.x + 20).translate([20, 0, 0]))`,
  // What two solids share, whose sides come to one another.
  'common.ts': `drawRectangle(40, 40).sketchOnPlane().extrude(20)
    .intersect(drawRectangle(20, 60).sketchOnPlane().extrude(30).translate([p.x, 0, 5]))`,
  // Their lower ends are one plane at the base: past it on one side there is nothing to share.
  'common-ends.ts': `drawRectangle(40, 40).sketchOnPlane().extrude(20)
    .intersect(drawRectangle(20, 60).sketchOnPlane().extrude(30).translate([0, 0, -p.x]))`,
  'ball-in-box.ts': `makeSphere(p.x + 8).intersect(makeBox([-7, -7, -7], [7, 7, 7]))`,
  'turning-tool.ts': `drawRectangle(60, 40).sketchOnPlane().extrude(20).cut(drawRectangle(8, 90).sketchOnPlane()
    .extrude(30).rotate(p.x + 20, [0, 0, 0], [0, 0, 1]).translate([0, 0, 10]))`,
};
const sources: Record<string, string> = {
  ...Object.fromEntries(examples.map((name) => [`${name}.ts`, exampleFiles(name)['project/main.ts'] as string])),
  // The post stands on the plate while `w` is above 1.
  'pieces.ts': `
    import { drawRectangle } from 'replicad';
    export const defaultParams = { w: 8 };
    export default (p: typeof defaultParams) =>
      drawRectangle(20, 20).sketchOnPlane().extrude(Math.max(p.w, 1))
        .fuse(drawRectangle(8, 8).sketchOnPlane().extrude(5).translate([0, 0, p.w]));
  `,
  ...Object.fromEntries(
    Object.entries({
      'round-end-cut.ts': `${roundEnd}.cut(drawRectangle(3, 4).sketchOnPlane().extrude(5).translate([1.5, 0, p.z]))`,
      'round-end-fuse.ts': `${roundEnd}.fuse(drawRectangle(3, 4).sketchOnPlane().extrude(8).translate([1.5, 0, p.z]))`,
      'notch-fuse.ts': `${notch}.fuse(drawRectangle(3, 3).sketchOnPlane().extrude(8).translate([7.5, 0, p.z]))`,
    }).map(([name, model]) => [
      name,
      `import { draw, drawRectangle } from 'replicad';
       export const defaultParams = { z: 10 };
       export default (p: typeof defaultParams) => ${model};`,
    ]),
  ),
  ...Object.fromEntries(
    Object.entries(moved).map(([name, model]) => [
      name,
      `import { draw, drawCircle, drawPolysides, drawRectangle, drawRoundedRectangle, makeBox, makeCompound, makeSphere }
         from 'replicad';
       export const defaultParams = { x: 0, y: 0 };
       export default (p: typeof defaultParams) => ${model};`,
    ]),
  ),
};

/** Ways for a callback to keep an answer under a name that a built-in has. */
const keepers = {
  module: `import * as kept from './keeper';`,
  pattern: `import { keep } from './keeper';\nconst kept: Record<string, typeof keep> = {}; [kept['max']] = [keep];`,
  pairs: `import { keep } from './keeper';\nconst kept = Object.fromEntries([['max', keep]]);`,
};
sources['keeper.ts'] = `
  let hits = 0;
  export const keep = (isHit: boolean) => { hits += isHit ? 1 : 0; return true; };
  export { keep as max };
  export const seen = () => hits;`;
for (const [name, head] of Object.entries(keepers)) {
  sources[`keep-${name}.ts`] = `
    import { drawRectangle, makeBaseBox } from 'replicad';
    import { seen } from './keeper';
    ${head}
    export const defaultParams = { w: 30 };
    export default (p: typeof defaultParams) => {
      const block = drawRectangle(p.w, 9).sketchOnPlane().extrude(25);
      const box = makeBaseBox(2, 2, 99).translateX(14).boundingBox;
      block.fillet(1, (e) => e.when(({ element }) => kept.max(!box.isOut(element.boundingBox))));
      return seen() > 0 ? block : block.translate([5, 0, 0]);
    };`;
}

const client = createRuntimeClient({
  transport: inProcessTransport({
    runtime: defineRuntime({ kernels: [replicadKernel({ wasm: 'single' })], bundlers: [esbuildBundler()] }),
    fileSystem: fromMemoryFs(sources),
    compute: { mode: 'memory' },
  }),
});
afterAll(async () => client.shutdown());

const contentOf = async (
  path: string,
  parameters: Record<string, number>,
  parametric: boolean,
): Promise<Uint8Array<ArrayBuffer>> => {
  const document = client.open({ source: { path }, watch: false, parameters });
  try {
    const outcome = await document.view('brep', { options: { parametric } }).rendering();
    if (outcome.superseded || !outcome.rendering.success) {
      throw new Error(`Expected a table: ${JSON.stringify(outcome)}`);
    }
    return outcome.rendering.artifact.content as Uint8Array<ArrayBuffer>;
  } finally {
    document.close();
  }
};

const artifacts = new Map<string, Promise<ParametricArtifact>>();
const artifactOf = async (path: string): Promise<ParametricArtifact> => {
  const known =
    artifacts.get(path) ??
    (async () => {
      const read = readParametricArtifact(await contentOf(path, {}, true), { strict: true });
      if (!read.ok) {
        throw new Error(read.issues[0].message);
      }
      return read.value;
    })();
  artifacts.set(path, known);
  return known;
};

const changedOf = (parameters: Record<string, number>): Record<string, number> =>
  Object.fromEntries(Object.entries(parameters).map(([name, value]) => [`/${name}`, value]));

describe('boolean guards', () => {
  it.each([
    ['table', 9],
    ['lego', 9],
    ['simple-tray', 7],
    ['pot-plant', 11],
  ] as const)('%s is exact in every continuous parameter it reads', async (name, count) => {
    const { slots } = await artifactOf(`${name}.ts`);
    expect(slots.filter(({ level }) => level === 'exact')).toHaveLength(count);
    // What is left is no continuous parameter of this build: a count, or a shelf that is off.
    expect(
      slots.filter(({ level, reason }) => level !== 'exact' && reason !== 'count' && reason !== 'unused-at-base'),
    ).toEqual([]);
  });

  it.each<[Example, Record<string, number>]>([
    ['table', { cornerRadius: 85.5 }],
    ['table', { cornerRadius: 115 }],
    ['table', { legInset: 14.5 }],
    ['table', { legInset: -7.6 }],
    ['lego', { wallThickness: -0.45 }],
    ['lego', { tubeHeight: 6.7 }],
    ['simple-tray', { baseThickness: -0.45 }],
    ['ibeam', { webThickness: -14.8 }],
    ['simple-tray', { filletRadius: 1.01 }],
    ['pot-plant', { filletRadius: 1.51 }],
    ['pot-plant', { drainageHoleOffset: 8 }],
  ])('%s never draws %o from its program: faces meet or part there', async (name, parameters) => {
    expect(planPreview(await artifactOf(`${name}.ts`), changedOf(parameters)).lane).not.toBe('program');
  });

  it.each<[Example, Record<string, number>]>([
    ['table', { cornerRadius: 85 }],
    ['table', { legInset: 15, width: 700, apronThickness: 25 }],
    ['lego', { wallThickness: 0.2, studDiameter: 5.2 }],
    ['lego', { tubeHeight: 7.4, tubeOuterDiameter: 6 }],
    ['lego', { height: 0.9, unit: 7.9 }],
    ['ibeam', { webThickness: 0.5, flangeThickness: 14 }],
    ['simple-tray', { filletRadius: 0.9, width: 180, height: 30 }],
    ['simple-tray', { wallThickness: 2.4, cornerRadius: 5 }],
    ['pot-plant', { filletRadius: 1.4, potInnerDiameter: 160, saucerGap: 2 }],
    ['pot-plant', { drainageHoleOffset: 25, wallThickness: 8, potInnerHeight: 140 }],
  ])('%s draws %o as a fresh build does', async (name, parameters) => {
    const artifact = (await artifactOf(`${name}.ts`)) as TracedArtifact;
    const changed = changedOf(parameters);
    expect(planPreview(artifact, changed).lane).toBe('program');
    const fresh = readFaceTable(await contentOf(`${name}.ts`, parameters, false));
    expect(fresh.ok && checkArrivedTable(artifact, changed, fresh.value)).toMatchObject({ outcome: 'agrees' });
  });

  it.each(['round-end-cut.ts', 'notch-fuse.ts'])(
    'never draws %s from its program: a face appears as the tool sinks',
    async (path) => {
      const artifact = await artifactOf(path);
      for (const z of [9.999, 9.5, 9, 7]) {
        expect(planPreview(artifact, { '/z': z }).lane).not.toBe('program');
      }
    },
  );

  it('draws a boss that sinks into a round end as a fresh build does', async () => {
    const artifact = (await artifactOf('round-end-fuse.ts')) as TracedArtifact;
    expect(planPreview(artifact, { '/z': 7 }).lane).toBe('program');
    const fresh = readFaceTable(await contentOf('round-end-fuse.ts', { z: 7 }, false));
    expect(fresh.ok && checkArrivedTable(artifact, { '/z': 7 }, fresh.value)).toMatchObject({ outcome: 'agrees' });
  });

  it.each([
    ['leaf-fuse.ts', [2, 6, 30, 70, -80]],
    ['leaf-cut.ts', [2, 6, 30, 70, -80]],
    ['leaf-drawn.ts', [2, 6, 30, 300, -300]],
    ['turning.ts', [4, 12, 30, -15]],
    ['turning-revolved.ts', [4, 12, 30, -10]],
  ] as const)('should keep every corner of %s at its own crossing, however far x goes', async (path, values) => {
    const artifact = await artifactOf(path);
    for (const x of values) {
      expect(planPreview(artifact, { '/x': x }).lane, String(x)).toBe('program');
      // oxlint-disable-next-line no-await-in-loop -- one kernel, one build at a time.
      const read = readFaceTable(await contentOf(path, { x }, false), { trusted: true });
      expect(read.ok && checkArrivedTable(artifact as TracedArtifact, { '/x': x }, read.value).outcome, String(x)).toBe(
        'agrees',
      );
    }
  });

  it.each([
    ['turning-shell.ts', 'a corner of a shelled outline turns the other way', 12],
    ['turning-shell.ts', 'the corner turns by less than the kernel tells from none', 7],
    ['thin-shell.ts', 'the wall gets too thin for the kernel to see a slight corner', 0.95],
    ['thin-shell-base.ts', 'the wall is too thin for that at the base', 0.9],
    ['filled-tray.ts', 'the shell does nothing at the base and a number of its solid grows', 4],
    ['filled-arm.ts', 'a wall with no room at the base gets it', 5],
    ['crossed-hollow.ts', 'the hollow crosses itself at the base', 8],
    ['fillet-slight.ts', 'a rounded corner turns the other way', 7.5],
    ['fillet-slight.ts', 'a corner turns too little for the kernel to round it', 5],
    ['fillet-slight-base.ts', 'the kernel does not round the corner at the base', 5],
    ['slot.ts', 'an outline comes to cross itself', 15],
    ['arc-shell.ts', 'the outline of a shell comes to cross itself', 90],
    ['slot-revolved.ts', 'the outline of a turned solid comes to cross itself', 15],
    ['bow-tie.ts', 'the outline crosses itself at the base', 2],
    ['bow-tie-shell.ts', 'the outline of a shell crosses itself at the base', 2],
    ['sloped-top.ts', 'a sloped line of a turned solid passes level', 5],
    ['triangle.ts', 'a corner of a triangle passes over the side opposite', 25],
    ['grown-arc.ts', 'an arc grows past another quarter point', 1],
    ['ring.ts', 'an arc turned about an axis is no ring torus any more', 20],
    ['tangent.ts', 'an arc turned about an axis leaves the tangency of its base', -0.003],
    ['back-on-itself.ts', 'the outline runs back on itself', 1],
    ['unshelled.ts', 'the shell does nothing at the base', -1],
    ['nothing-left.ts', 'the base build has no face', 0.5],
    ['finder-max.ts', 'a finder loses the face it found', -9.4],
    ['level-parts.ts', 'the surface of two parts becomes two', -9.4],
    ['across-circle.ts', 'a finder may find a circle through a plane across it', -2],
    ['fillet-box.ts', 'an edge comes into the box of a finder', 5.01],
    ['box-depth.ts', 'an edge is in a box, but nearly on its side', 4.9995],
    ['box-depth-across.ts', 'a wall is in a box, but nearly on its side', 4.9995],
    ['box-depth-revolved.ts', 'a circle is in a box, but nearly on its side', 4.9995],
    ['slight-round.ts', 'an arc gets too small for the kernel', 3.999],
    ['slight-hole.ts', 'a circle gets too small for the kernel', 3.995],
    ['slight-side.ts', 'an edge gets too short for the kernel', 4.9995],
    ['fillet-side.ts', 'a blend comes to have no room', -7.51],
    ['fillet-twice.ts', 'no guard says what a second fillet does', 3],
    ['fillet-shell.ts', 'no guard says what a shell of a rounded solid does', 3],
    ['fillet-when-box.ts', 'the lift has no rule for what a callback asks', 3],
    ['fillet-when.ts', 'a callback comes to keep another edge', 3.01],
    ['when-point.ts', 'a callback asks for another point of an edge too', 1],
    ['when-times.ts', 'a callback multiplies the last bits of a middle', 1],
    ['when-times-hypot.ts', 'a callback multiplies the last bits of a length', 1e-11],
    ['when-low.ts', 'a callback compares a middle with the least so far', 1.5],
    ['when-last.ts', 'a callback compares a middle with the one before', 3],
    ['when-kept.ts', 'a callback keeps the point of the edge before', 1.5],
    ['when-limit.ts', 'a parameter bounds the step from the edge before', 1.5],
    ['when-length.ts', 'a callback keeps the length of the edge before', 5],
    ['when-rest.ts', 'a middle comes to where a remainder jumps', 5],
    ['when-angle.ts', 'a middle comes to where an angle jumps', -1],
    ['sagitta.ts', 'an arc through a point comes to bend the other way', 5],
    ['drawn-hole.ts', 'the lift has no rule for the seam of a drawn hole', 1],
    ['holes.ts', 'two holes of one cut come together', 15],
    ['turned-hole.ts', 'a turned tool comes to a side', 28],
    ['common.ts', 'a side of one solid comes into the other', 11],
    ['common-ends.ts', 'an end of one solid comes into the other', -1],
    ['ball-in-box.ts', 'no guard says how a ball meets a wall', 0.5],
    ['three-points.ts', 'an arc through a point grows past a quarter point', 4],
    ['dome.ts', 'the lift has no rule for the ends of a ball', 1],
    ['ball.ts', 'the lift has no rule for the ends of a ball', 1],
    ['poles.ts', 'nothing says where the edges of a free-form side go', 1],
    ['turning-tool.ts', 'no guard says what a tool that turns meets', 1],
  ])('should leave %s to the kernel: %s', async (path, _, x) => {
    expect(planPreview(await artifactOf(path), { '/x': x }).lane).not.toBe('program');
  });

  it.each([
    ['thin-shell.ts', 0.5],
    ['fillet-slight.ts', 2],
    ['tray-twice.ts', 9],
    ['slot.ts', 9],
    ['arc-shell.ts', 1],
    ['slot-revolved.ts', 9],
    ['finder-max.ts', -8.8],
    ['level-parts.ts', -8.8],
    ['fillet-box.ts', 4.99],
    ['fillet-side.ts', 9],
    ['box-depth.ts', 4.998],
    ['box-depth-across.ts', 4.998],
    ['box-depth-revolved.ts', 4.998],
    ['slight-round.ts', 3.98],
    ['slight-hole.ts', 3.98],
    ['slight-side.ts', 4.98],
    ['fillet-all.ts', -30],
    ['fillet-all.ts', 60],
    ['fillet-side.ts', -7.48],
    ['fillet-when.ts', 2.99],
    ['when-radius.ts', 5],
    ['when-rest.ts', 2.9],
    ['when-angle.ts', -0.9],
    ['sloped-top.ts', 3.9],
    ['sloped-top.ts', -9],
    ['triangle.ts', 19.9],
    ['triangle.ts', -9],
    ['grown-arc.ts', -1],
    ['ring.ts', 17.9],
    ['ring-fillet.ts', 3],
    ['tangent-height.ts', -1],
    ['polygon.ts', 15],
    ['sagitta.ts', -3],
    ['three-points.ts', -2],
    ['tangent-to.ts', 5],
    ['scaled.ts', 1.5],
    ['turned-about-x.ts', 9],
    ['turned-about-x.ts', -9],
    ['line-mirror.ts', 7],
    ['box.ts', 9],
    ['turned-hole.ts', -20],
    ['solid-mirror.ts', 7],
    ['side-by-side.ts', 9],
    ['holes.ts', 9],
    ['posts.ts', 5],
    ['posts.ts', -5],
    ['common.ts', 9],
  ] as const)('should still draw %s from its program as a fresh build does at x = %d', async (path, x) => {
    const artifact = await artifactOf(path);
    expect(planPreview(artifact, { '/x': x }).lane).toBe('program');
    const read = readFaceTable(await contentOf(path, { x }, false), { trusted: true });
    expect(read.ok && checkArrivedTable(artifact as TracedArtifact, { '/x': x }, read.value).outcome).toBe('agrees');
  });

  it('should say that a test of the geometry is behind a parameter when the lift has no rule for it', async () => {
    const { slots } = await artifactOf('fillet-when-box.ts');
    expect(slots.find(({ name }) => name === 'y')).toMatchObject({ level: 'structural', reason: 'geometry-read' });
  });

  it.each(Object.keys(keepers))('should follow no answer a callback may have kept by a %s', async (name) => {
    const { slots } = await artifactOf(`keep-${name}.ts`);
    expect(slots).toMatchObject([{ name: 'w', level: 'structural', reason: 'escape' }]);
  });

  it('refuses a contact that holds on one piece of `Math.max` only', async () => {
    const artifact = await artifactOf('pieces.ts');
    expect(artifact.slots).toMatchObject([{ name: 'w', level: 'exact' }]);
    expect(planPreview(artifact, { '/w': 1.5 }).lane).toBe('program');
    expect(planPreview(artifact, { '/w': 0.5 }).lane).toBe('kernel');
  });
});
