// @vitest-environment node
/**
 * Boolean separation guards against the real kernel (charter W34a). A parameter the lift calls `exact` across a fuse or
 * a cut must draw what a fresh build draws wherever its guards pass, and the collisions of the example models, where
 * two faces that were apart meet, must never reach the program lane.
 */
import { checkArrivedTable } from '@taucad/brep-lift-core/check';
import { readFaceTable, readParametricArtifact } from '@taucad/brep-table-core';
import type { ParametricArtifact, TracedArtifact } from '@taucad/brep-table-core';
import { massRates } from '@taucad/brep-table-core/rates';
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
/** A box with no room for the walls of its shell until `x` is over 2. */
const noRoom = `makeBaseBox(20, 20, 30).shell(12 - p.x, (f) => f.inPlane('XY', 30))`;
/** A tray round it, whose own walls go where the sides of that shell's hollow would. */
const tray = `makeBaseBox(46 - 2 * p.x, 46 - 2 * p.x, 19 + p.x).translate([0, 0, 11 - p.x])
  .shell(1, (f) => f.inPlane('XY', 30))`;
/** The same two with room for both hollows at the base, the tray at `x` and `y`. */
const hollowsAt = (x: number, y: number): string => `makeBaseBox(20, 20, 30).shell(6 - p.x, (f) => f.inPlane('XY', 30)),
  makeBaseBox(34 - 2 * p.x, 34 - 2 * p.x, 25 + p.x).translate([${x}, ${y}, 5 - p.x]).shell(1, (f) => f.inPlane('XY', 30))`;
const block = `makeBaseBox(4, 5, 4).translate([61, 9, 52])`;
/** A tray with its inner walls from `low` to `x` and `y`, its floor at `floor`, and open at `top`. */
const trayAt = ({ low, x, y, floor, top }: Record<'low' | 'x' | 'y' | 'floor' | 'top', string>): string =>
  `draw([${low} - 1, ${low} - 1]).hLineTo(${x} + 1).vLineTo(${y} + 1).hLineTo(${low} - 1).close()
    .sketchOnPlane('XY', ${floor} - 1).extrude(${top} - (${floor}) + 1).shell(1, (f) => f.inPlane('XY', ${top}))`;
/** A plate with an outline cut out of it. */
const holed = (hole: string): string => `drawRectangle(40, 40).cut(${hole}).sketchOnPlane().extrude(7)`;
/** An L whose inner corner is at [18, 12]. */
const ell = `draw([0, 0]).hLine(30).vLine(12).hLine(-12).vLine(10).hLineTo(0).close()`;
/** The half of a turned part: a shaft with a slope and a collar. */
const half = `draw([5, 0]).hLine(20).vLine(4).lineTo([12, 14]).hLineTo(5).close()`;
const moved: Record<string, string> = {
  'offset-out.ts': `${ell}.offset(p.x + 2).sketchOnPlane().extrude(5)`,
  'offset-in.ts': `${ell}.offset(p.x - 2).sketchOnPlane().extrude(5)`,
  // The same the other way round: out is out.
  'offset-clockwise.ts': `draw([0, 0]).vLine(22).hLine(18).vLine(-10).hLine(12).vLineTo(0).close()
    .offset(p.x + 2).sketchOnPlane().extrude(5)`,
  'offset-turned-in.ts': `${half}.offset(p.x - 1).sketchOnPlane('XZ').revolve()`,
  'offset-turned-out.ts': `${half}.offset(p.x + 1).sketchOnPlane('XZ').revolve()`,
  'offset-circle.ts': `drawCircle(10).offset(p.x - 3).sketchOnPlane().extrude(5)`,
  // A ring beside the edge of a plate.
  'offset-ring.ts': `drawRoundedRectangle(40, 30, 6).cut(drawRoundedRectangle(40, 30, 6).offset(p.x - 4))
    .sketchOnPlane().extrude(3)`,
  // Lips 6 mm apart over a wider pocket.
  'offset-lips.ts': `draw([0, 0]).hLine(40).vLine(20).hLine(-17).vLine(-4).hLine(9).vLine(-10).hLine(-24).vLine(10)
    .hLine(9).vLine(4).hLineTo(0).close().offset(p.x + 1).sketchOnPlane().extrude(5)`,
  // The library takes a flat arc for one of its other points, and the outline for one that runs the other way.
  'offset-flat-arc.ts': `draw([0, 0]).hLine(30).vLine(50).threePointsArcTo([0, 50], [15, 56 + p.x]).close()
    .offset(2).sketchOnPlane().extrude(5)`,
  'offset-slight.ts': `draw([0, 0]).hLine(20).vLine(10).lineTo([10, 12 + p.x]).lineTo([0, 10]).close()
    .offset(1).sketchOnPlane().extrude(5)`,
  'offset-tiny-arc.ts': `drawRoundedRectangle(740, 680, p.x + 5).offset(90).sketchOnPlane().extrude(5)`,
  // A line that runs smoothly into an arc of a radius of 0.51 mm, 7 m from the origin, whose end is `p.x + 0.6` along the line.
  'offset-slight-arc.ts': `draw([5000, 5000]).lineTo([5300, 5100]).tangentArcTo([
    5300 + (3 * (p.x + 0.6) - ((p.x + 0.6) * (p.x + 0.6)) / 1.02) / Math.sqrt(10),
    5100 + (p.x + 0.6 + (3 * (p.x + 0.6) * (p.x + 0.6)) / 1.02) / Math.sqrt(10),
  ]).lineTo([5200, 5500]).close().offset(500).sketchOnPlane().extrude(5)`,
  'offset-holes.ts': `drawRectangle(40, 30).cut(drawCircle(5)).offset(p.x + 2).sketchOnPlane().extrude(5)`,
  'offset-mitre.ts': `drawRectangle(40, 30).offset(p.x + 2, { lineJoinType: 'miter' }).sketchOnPlane().extrude(5)`,
  'offset-by-arc.ts': `draw([0, 0]).hLine(30).vLine(50).threePointsArcTo([0, 50], [15, 56]).close()
    .offset(p.x - 2).sketchOnPlane().extrude(5)`,
  'hole.ts': holed('drawCircle(5).translate(p.x, 3)'),
  'holes.ts': holed('drawCircle(5).translate(-6, 0)).cut(drawCircle(4).translate(p.x + 6, 3)'),
  'hole-in-hole.ts': holed('drawCircle(4).translate(p.x, 0)).cut(drawCircle(8)'),
  'hole-round.ts': `drawRoundedRectangle(40, 40, 8).cut(drawCircle(4).translate(p.x + 6, 12)).sketchOnPlane('YZ').extrude(7)`,
  'notch-flush.ts': holed('drawRectangle(10, 10).translate(p.x + 5, 15)'),
  'hole-flush.ts': holed('drawRectangle(10, 10).translate(15 + p.x, 3)'),
  'hole-tool.ts': holed('drawCircle(9).cut(drawCircle(p.x + 4))'),
  // The post stands on the plane of the plate's top: over a hole, where all of its end shows, or beside it.
  'post-over-hole.ts': `${holed('drawCircle(6)')}.fuse(drawCircle(3).sketchOnPlane().extrude(10).translate([0, 0, 7 + p.x]))`,
  'post-by-hole.ts': `${holed('drawCircle(3)')}.fuse(drawCircle(4).sketchOnPlane().extrude(10).translate([10, 0, 7 + p.x]))`,
  'moved-twice.ts': `drawRoundedRectangle(20, 14, 3).translate(p.x, 0).translate([0, p.x]).sketchOnPlane('XZ').extrude(6)`,
  'arc-three.ts': `draw([0, 0]).hLine(20).threePointsArcTo([20, 16], [23 + p.x, 8]).hLineTo(0).close()
    .sketchOnPlane().extrude(5)`,
  'arc-to.ts': `draw([0, 0]).hLine(20).tangentArcTo([32, p.x + 8]).vLine(20).hLineTo(0).close().sketchOnPlane().extrude(5)`,
  // The table of the kernel has a loop that is open by a step of its 32-bit angles, on a radius of 7 m.
  'arc-flattest.ts': `draw([0, 0]).hLine(13.379).threePointsArcTo([4.683738039366839, 12.644],
    [11.440620952236728 + 0.2 - p.x, 2.823575899793501]).lineTo([0, 19.806]).closeWithMirror().sketchOnPlane().extrude(11.547)`,
  // The same on 0.6 m, in a face that is 0.23 mm wide.
  'arc-sliver.ts': `draw([-2.238, 1.909]).lineTo([11.628, 2.049]).tangentArcTo([17.662, 3 - p.x]).close().sketchOnPlane()
    .extrude(14)`,
  'box.ts': `makeBox([-10, 20, 12], [10, -10, 0]).cut(makeBox([-3, -3, 4 + p.x], [3, 3, 20]))`,
  // A rib whose slope turns, in a foot and a wall 30 high: its corner is over the wall past `x` = 10.
  'rib.ts': `makeBaseBox(40, 30, 5).fuse(makeBaseBox(40, 5, 30).translate([0, -12.5, 0]))
    .fuse(draw([-12, 3]).lineTo([10, 3]).lineTo([-12, p.x + 20]).close().sketchOnPlane('YZ', -2).extrude(4))`,
  // Its slanted side leaves through the end of the plate, and through its side past `x` = 17.
  'slant.ts': `makeBaseBox(40, 30, 5)
    .cut(draw([-5, -20]).hLine(10).lineTo([p.x + 5, 20]).hLineTo(-5).close().sketchOnPlane('XY', -1).extrude(9))`,
  // Two of its sides are one at `x` = -4.
  'nearly-one.ts': `draw([-15, 0]).hLine(30).lineTo([14, 10]).lineTo([0, p.x + 14]).lineTo([-14, 10]).close()
    .sketchOnPlane().extrude(8).cut(drawCircle(3).translate(0, 5).sketchOnPlane().extrude(8))`,
  // Its two arcs are one at `x` = 1.
  'one-arc.ts': `draw([0, 0]).hLine(30).vLine(10).tangentArc(-5, 5).tangentArc(-4 - p.x, -4 - p.x).lineTo([12, 8])
    .hLineTo(0).close().sketchOnPlane().extrude(12).cut(drawCircle(2).translate(6, 4).sketchOnPlane().extrude(12))`,
  'half-circle.ts': `draw([-20, 0]).hLineTo(20).lineTo([p.x + 12, 30]).threePointsArcTo([-12 - p.x, 30], [0, 42 + p.x])
    .close().sketchOnPlane('XZ', -5).extrude(10).cut(drawCircle(6).translate(0, 30).sketchOnPlane('XZ', -20).extrude(40))`,
  // The hole comes to where the slope of the solid starts at `x` = 2.
  'turned-bolt.ts': `draw([0, 0]).hLine(20).vLine(4).lineTo([10, 12]).hLineTo(0).close().sketchOnPlane('XZ').revolve()
    .cut(makeCylinder(2, 30, [p.x + 6, 0, -5]))`,
  // The slot in a bore: under a tenth of what is left the kernel does not make one wall of that across its seam.
  'keyway.ts': `makeCylinder(20, 10).cut(makeCylinder(6, 10).fuse(makeBaseBox(9, p.x + 4, 10).translate([-4.5, 0, 0])))`,
  // The end of the tool is on the plate's top under a turned boss: past it the tool is in the boss.
  'sunk.ts': `makeBaseBox(40, 40, 10)
    .fuse(draw([0, 10]).hLine(10).lineTo([8, 20]).hLineTo(0).close().sketchOnPlane('XZ').revolve())
    .cut(makeCylinder(3, p.x + 10))`,
  // Turned solids whose profile comes back to the axis by a step as long as the one that left it, live on the tape.
  'disc.ts': `draw([0, 0]).hLine(p.y + 12).vLine(p.x + 20).hLine(-12 - p.y).close().sketchOnPlane('XZ').revolve()`,
  'disc-bore.ts': `draw([0, 0]).hLine(p.y + 12).vLine(p.x + 20).hLine(-12 - p.y).close().sketchOnPlane('XZ').revolve()
    .cut(makeCylinder(4, 60, [0, 0, -10]))`,
  'stepped-shaft.ts': `draw([0, 0]).hLine(p.y + 12).vLine(8).hLine(-4).vLine(p.x + 14).hLine(-8 - p.y).close()
    .sketchOnPlane('XZ').revolve()`,
  // The step back is of its own length: only at `y` = 0 does the profile end on the axis.
  'disc-open.ts': `draw([0, 0]).hLine(12).vLine(p.x + 20).hLine(p.y - 12).close().sketchOnPlane('XZ').revolve()`,
  'full-ring.ts': `makeCylinder(20, 10).cut(drawCircle(3).translate(p.x + 20, 5).sketchOnPlane('XZ').revolve())`,
  'shell-post.ts': `drawRectangle(40, 30).sketchOnPlane().extrude(10).shell(2, (f) => f.inPlane('XY', 10))
    .fuse(drawCircle(3).sketchOnPlane('XY', 1).extrude(8).translate([p.x, 0, 0]))`,
  // A tab in the wall of a rounded lid: it comes to the blend at `x` = 8.
  'fillet-tab.ts': `drawCircle(20).sketchOnPlane().extrude(15).fillet(3, (e) => e.inPlane('XY', 15))
    .shell(1.5, (f) => f.inPlane('XY')).fuse(makeBaseBox(8, 8, 2).translate([23.2, 0, p.x + 2]))`,
  // Past `x` = 1.6 the fillet's torus is no ring, and the kernel's offset of it is another kind of surface.
  'blend-shell.ts': `drawCircle(11.2).sketchOnPlane().extrude(21).fillet(p.x + 4, (e) => e.inPlane('XY', 21))
    .shell(1.7, (f) => f.inPlane('XY')).fuse(makeBaseBox(8, 4, 1.7).translate([14.3, 0, 0]))`,
  // A slot as narrow as its round ends, and one that is so at `x` = 0 alone.
  'round-slot.ts': `makeBaseBox(60, 60, 5).cut(drawRoundedRectangle(p.x * 1.6 + 14.4, p.x + 9, (p.x + 9) / 2).sketchOnPlane()
    .extrude(9))`,
  'nearly-slot.ts': `makeBaseBox(60, 60, 5).cut(drawRoundedRectangle(20, p.x + 9, 4.5).sketchOnPlane().extrude(9))`,
  // The same tab, not in the wall of a hollow, on a lid that was moved after its fillet: it comes to the blend at `x` = 6.
  'moved-lid.ts': `drawCircle(20).sketchOnPlane().extrude(15).fillet(3, (e) => e.inPlane('XY', 15)).translate([0, 0, -10])
    .fuse(makeBaseBox(8, 8, 2).translate([22, 0, p.x - 6]))`,
  // The cylinder is inside the hexagon down to `x` = -4.2.
  'hexagon.ts': `drawPolysides(p.x + 10, 6).sketchOnPlane().extrude(5).fuse(makeCylinder(5, 12))`,
  'lying.ts': `makeBaseBox(20, 20, 20).cut(makeCylinder(4, 30, [15, p.x, 10], [-1, 0, 0]))`,
  'lying-blind.ts': `makeBaseBox(20, 20, 20).cut(makeCylinder(4, 30, [0, p.x - 25, 10], 'Y'))`,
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
  // The kernel takes a line that hardly leans for an upright one: the cone of the base is a cylinder there.
  'upright.ts': `draw([0, 0]).hLine(10).lineTo([12 - p.x, 20]).hLineTo(0).close().sketchOnPlane('XZ').revolve()`,
  // A neck between two arcs, 3.4 mm wide: the hollow closes in it at walls of 1.7 mm, and no edge gets short.
  'closed-neck.ts': `draw([-3, 0]).hLine(13).vLine(3).tangentArc(-6, 5).tangentArc(0, 6).tangentArc(6, 5).vLine(3).hLine(-13)
    .close().sketchOnPlane().extrude(9).shell(p.x + 1, (f) => f.inPlane('XY', 9))`,
  'closed-neck-below.ts': `draw([-3, 0]).hLine(13).vLine(3).tangentArc(-6, 5).tangentArc(0, 6).tangentArc(6, 5).vLine(3).hLine(-13)
    .close().sketchOnPlane().extrude(9).shell(p.x + 1, (f) => f.inPlane('XY', 0))`,
  // One wall of the two level ones is opened: a wall of 1.6 mm still leaves a hollow, 1.4 mm high.
  'low-channel.ts': `draw([0, 0]).hLine(10).vLine(3).hLineTo(0).close().sketchOnPlane('XZ').extrude(8).translate([0, 0, 10])
    .shell(p.x + 1, (f) => f.inPlane('XY', 13))`,
  'two-shells.ts': `[${noRoom}, ${tray}]`,
  'two-shells-group.ts': `makeCompound([${noRoom}, ${tray}])`,
  'two-shells-nested.ts': `makeCompound([${block}, makeCompound([${tray}, ${noRoom}])])`,
  'two-shells-moved.ts': `makeCompound([${block}, makeCompound([${tray}, ${noRoom}]).mirror('XZ')]).rotate(20).translate([3, 4, 5])`,
  'two-shells-fuse.ts': `${noRoom}.fuse(${tray})`,
  'two-shells-group-fuse.ts': `makeCompound([${noRoom}.fuse(${block}), ${tray}])`,
  // The kernel's shell leaves this one whole, outwards round a corner that turns in, though its hollow would have room. The
  // trays have a wall for each side of that hollow.
  'unshelled-group.ts': `makeCompound([draw([0, 0]).hLine(40).vLine(5).hLine(-35).vLine(25).hLine(-5).close()
    .sketchOnPlane().extrude(20).shell(-3 - p.x, (f) => f.inPlane('XY', 20)),
    ${trayAt({ low: '-3 - p.x', x: '43 + p.x', y: '33 + p.x', floor: '-3 - p.x', top: '20' })},
    ${trayAt({ low: '-70', x: '8 + p.x', y: '8 + p.x', floor: '-90', top: '-60.5' })}])`,
  'two-hollows.ts': `[${hollowsAt(0, 0)}]`,
  'two-hollows-group.ts': `makeCompound([${hollowsAt(50, 0.3)}])`,
  // Two trays that share a whole side, and one tray beside itself with a boss.
  'two-trays-touch.ts': `makeCompound([makeBaseBox(20, 30, 20 + p.x).shell(2, (f) => f.inPlane('XY', 20 + p.x)),
    makeBaseBox(20, 30, 20 + p.x).translate([20, 0, 0]).shell(3, (f) => f.inPlane('XY', 20 + p.x))])`,
  'tray-and-boss.ts': `((body) => [body.clone(), body.fuse(makeBaseBox(4, 4, 30))])(
    makeBaseBox(20, 30, 20).shell(p.x + 2, (f) => f.inPlane('XY', 20)))`,
  // Each opens other faces of the same box, so what the kernel made of one says nothing of the other.
  'trays-other-ends.ts': `[makeBaseBox(20, 30, 20).shell(p.x + 2, (f) => f.inPlane('XY', 20)),
    makeBaseBox(20, 30, 20).shell(p.x + 2, (f) => f.parallelTo('XY'))]`,
  'closed-ring.ts': `draw([8, 0]).hLine(5 - p.x).vLine(20).hLineTo(8).close().sketchOnPlane('XZ').revolve()
    .shell(1, (f) => f.inPlane('XY', 20))`,
  // The corner at the bottom turns by 5 degrees; the side of the hollow after it is 0.02 mm long at 4.5455.
  'short-side.ts': `draw([0, 0]).lineTo([0, 21]).lineTo([20, 21]).lineTo([20, 0.0875 * (6 - p.x)]).lineTo([p.x + 14, 0]).close()
    .sketchOnPlane().extrude(14).shell(1.5, (f) => f.inPlane('XY', 14))`,
  // A side wall that comes to stand square on the opened face: the ends of its edges there become one.
  'square-rim.ts': `draw([0, 0]).hLine(20).lineTo([25 - p.x, 30]).hLineTo(0).close().sketchOnPlane('XZ').extrude(8)
    .shell(1, (f) => f.inPlane('XY', 30))`,
  'flat-arc.ts': `draw([0, 0]).hLine(20).vLine(5).hLine(-3).tangentArc(-10, 3 - p.x).lineTo([0, 9]).close().sketchOnPlane()
    .extrude(8)`,
  // Its hollow is `x` + 1 shorter at one end: there is hardly an arc left of it at 2.95.
  'flat-hollow.ts': `draw([0, 0]).hLine(20).tangentArc(4, 0.08).vLineTo(15).hLineTo(0).close().sketchOnPlane().extrude(8)
    .shell(p.x + 1, (f) => f.inPlane('XY', 8))`,
  'flat-ring.ts': `draw([0, 0]).hLine(20).vLine(5).tangentArc(3 - p.x, 10).hLineTo(0).close().sketchOnPlane('XZ').revolve()`,
  // The same arcs in a shell of revolution, where no edge of a face has the sweep.
  'flat-turned.ts': `draw([5, 0]).hLineTo(40).vLine(5).tangentArc(0.36 - p.x, 9).hLineTo(5).close().sketchOnPlane('XZ').revolve()
    .shell(1, (f) => f.inPlane('XY', 0))`,
  'flat-turned-hollow.ts': `draw([5, 0]).hLine(20).vLine(5).tangentArc(0.08, 4).hLineTo(5).close().sketchOnPlane('XZ').revolve()
    .shell(p.x + 1, (f) => f.inPlane('XY', 0))`,
  // An arc too flat for the 32-bit angles of the table, in a face 0.23 mm wide.
  'flat-sliver.ts': `draw([-2.238, 1.909]).lineTo([11.628, 2.049]).tangentArc(6.034, 0.951 - p.x).close().sketchOnPlane()
    .extrude(14)`,
  // An arc that ends on the opened face: the hollow's own ends there further on, and the kernel lengthens it by a tenth
  // of the rest of its circle. Then the hollow is gone, and a turned solid loses its rim.
  'arc-rim.ts': `draw([0, 0]).hLine(20).tangentArc(5 - p.x, 8).lineTo([0, 8]).close().sketchOnPlane('XZ').extrude(30)
    .shell(1, (f) => f.inPlane('XY', 8))`,
  'arc-rim-wall.ts': `draw([0, 0]).hLine(20).tangentArc(5, 8).lineTo([0, 8]).close().sketchOnPlane('XZ').extrude(30)
    .shell(p.x + 1, (f) => f.inPlane('XY', 8))`,
  'arc-rim-turned.ts': `draw([0, 0]).hLine(20).tangentArc(5, 8).lineTo([0, 8]).close().sketchOnPlane('XZ').revolve()
    .shell(p.x + 1, (f) => f.inPlane('XY', 8))`,
  'arc-rim-below.ts': `draw([0, 12]).hLine(23).vLine(-5).tangentArc(-3 - p.x, -7).hLineTo(0).close()
    .sketchOnPlane('XZ').extrude(30).shell(1, (f) => f.inPlane('XY', 0))`,
  'arc-rim-base.ts': `draw([0, 0]).hLine(20).tangentArc(5, 8).lineTo([0, 8]).close().sketchOnPlane('XZ').extrude(30)
    .shell(p.x + 2.5, (f) => f.inPlane('XY', 8))`,
  // An arc that touches the opened face. Its offset crosses that one at two circles as far from the old rim: where the
  // kernel meets both, rounding chooses, and it builds no valid solid round the wrong one.
  'thin-rim.ts': `draw([0, 0]).hLineTo(p.y + 13.756706).tangentArc(5, 5).vLineTo(15).hLineTo(0).close()
    .sketchOnPlane('XZ').revolve().shell(-(p.x + 1.243283), (f) => f.parallelTo('XY'))`,
  'thin-rim-base.ts': `draw([0, 0]).hLineTo(p.x + 20).tangentArc(5, 5).vLineTo(15).hLineTo(0).close()
    .sketchOnPlane('XZ').revolve().shell(-0.25, (f) => f.parallelTo('XY'))`,
  'thin-rim-fillet.ts': `makeCylinder(39.529896, 15.943388).fillet(9.01934, (e) => e.inPlane('XY'))
    .shell(-(p.x + 4.396897), (f) => f.parallelTo('XY'))`,
  // The same in a hollow under an arc, which the other circle is on however thick the wall is.
  'thin-rim-under.ts': `draw([0, 0]).hLineTo(22).vLineTo(20).hLineTo(p.x + 17)
    .threePointsArcTo([p.x + 12, 15], [p.x + 12 + 5 * Math.SQRT1_2, 20 - 5 * Math.SQRT1_2]).hLineTo(0).close()
    .sketchOnPlane('XZ').revolve().shell(0.2, (f) => f.inPlane('XY', 15))`,
  // The kernel cuts a torus in exact circles while it is a ring: here until the wall is 2 mm.
  'cut-blend.ts': `makeCylinder(12, 22).fillet(5, (e) => e.inPlane('XY')).shell(-(p.x + 1.5), (f) => f.parallelTo('XY'))`,
  'cut-blend-base.ts': `makeCylinder(12, 22).fillet(5, (e) => e.inPlane('XY')).shell(-(p.x + 9), (f) => f.parallelTo('XY'))`,
  'cut-arc.ts': `draw([0, 0]).hLineTo(7).tangentArc(5, 5).vLineTo(22).hLineTo(0).close().sketchOnPlane('XZ').revolve()
    .shell(-(p.x + 1.5), (f) => f.parallelTo('XY'))`,
  'cut-arc-base.ts': `draw([0, 0]).hLineTo(7).tangentArc(5, 5).vLineTo(22).hLineTo(0).close().sketchOnPlane('XZ').revolve()
    .shell(-(p.x + 9), (f) => f.parallelTo('XY'))`,
  'cut-belt.ts': `draw([0, 0]).hLineTo(9).threePointsArcTo([9, 8], [11, 4]).hLineTo(0).close().sketchOnPlane('XZ').revolve()
    .shell(-(p.x + 0.5), (f) => f.parallelTo('XY'))`,
  // Nothing cuts this blend, which touches both walls beside it: the kernel sweeps its borders, ring or none. The same of
  // an arc is right too, but is left to the kernel.
  'swept-blend.ts': `makeCylinder(12, 22).fillet(5, (e) => e.inPlane('XY')).shell(-(p.x + 1.5), (f) => f.inPlane('XY', 22))`,
  'swept-arc.ts': `draw([0, 0]).hLineTo(7).tangentArc(5, 5).vLineTo(22).hLineTo(0).close().sketchOnPlane('XZ').revolve()
    .shell(-(p.x + 1.5), (f) => f.inPlane('XY', 22))`,
  // An arc of the bore that bulges to the axis, with nothing to cut it: past a wall of 2 mm the kernel's own solid
  // crosses its axis.
  'bulge-arc.ts': `draw([6, 0]).hLineTo(18).tangentArc(4, 4).vLineTo(18).hLineTo(14).vLineTo(8).hLineTo(6).tangentArc(0, -8).close()
    .sketchOnPlane('XZ').revolve().shell(-(p.x + 1), (f) => f.inPlane('XY', 18))`,
  'bulge-wall.ts': `draw([6, 0]).hLineTo(18).tangentArc(4, 4).vLineTo(18).hLineTo(2).vLineTo(4).tangentArcTo([6, 0]).close()
    .sketchOnPlane('XZ').revolve().shell(-(p.x + 1), (f) => f.inPlane('XY', 18))`,
  // The kernel joins the corner of a cut to the end of a seam within 0.001 mm, the tolerance of the shell.
  'hollow-seam.ts': `drawCircle(0.45).sketchOnPlane('XY').extrude(0.3).shell(0.05, (f) => f.inPlane('XY'))
    .cut(makeBox([-1, -1, -1], [0.05, p.x + 0.2, 1]))`,
  // Less than 1e-7 of its length high, a cone is a free-form face to the kernel.
  'flat-cone.ts': `draw([0, 30]).hLineTo(1760).lineTo([300, 510 - p.x]).hLineTo(0).close().sketchOnPlane('XZ').revolve()`,
  // The kernel rounds the hollow's corner about (8, 8), and the hole has all of that arc: of its two ends, one leaves first.
  'hidden-join.ts': `draw([0, 0]).hLineTo(20).vLineTo(8).hLineTo(8).vLineTo(20).hLineTo(0).close().sketchOnPlane('XY')
    .extrude(10).shell(p.x + 1.6, (f) => f.inPlane('XY', 10)).cut(makeCylinder(2.85, 30).translate([6.5, 8.6, -5]))`,
  // The hole has the whole of that arc and the sharp corner past it too, which no face has: when that leaves, the drag
  // goes to the kernel as well.
  'hidden-corner.ts': `draw([0, 0]).hLineTo(20).vLineTo(8).hLineTo(8).vLineTo(20).hLineTo(0).close().sketchOnPlane('XY')
    .extrude(10).shell(2, (f) => f.inPlane('XY', 10)).cut(makeCylinder(p.x + 3.1, 30).translate([8, 8.1, -5]))`,
  // Its tool starts level with the bottom: once it cuts, the kernel writes that plane from the other side.
  'level-cut.ts': `drawRectangle(30, 20).sketchOnPlane('XY').extrude(10).cut(makeBaseBox(50, 50, 10).translateZ(p.x - 10))`,
  // A ball and a cone are cut in exact circles of any size, until the wall comes to the centre, or the hollow to the tip.
  'cut-ball.ts': `draw([0, 0]).hLineTo(9).threePointsArcTo([9, 8], [Math.sqrt(97), 4]).hLineTo(0).close().sketchOnPlane('XZ')
    .revolve().shell(p.x + 1, (f) => f.parallelTo('XY'))`,
  'cut-cone.ts': `draw([0, 0]).hLineTo(4).lineTo([12, 20]).hLineTo(0).close().sketchOnPlane('XZ').revolve()
    .shell(p.x + 1, (f) => f.parallelTo('XY'))`,
  // An edge shorter than the kernel may keep, which the depth has nothing to do with.
  'short-edge.ts': `draw([0, 0]).hLine(20).vLine(10).line(-p.y - 0.005, p.y + 0.005).hLineTo(0).close().sketchOnPlane()
    .extrude(p.x + 30)`,
  // The hollow's arc hardly rises over the opened face, 8 above its centre: by 0.0005 at 0.7995.
  'arc-top.ts': `draw([0, -5]).hLine(20).vLine(5).tangentArc(Math.sqrt(17) - 9, 8).hLineTo(0).close().sketchOnPlane('XZ')
    .extrude(9).shell(p.x + 0.2, (f) => f.inPlane('XY', 8))`,
  // The hollow's arc meets the opened face at 0.05 radians, and the kernel puts the corner there 2e-5 mm off.
  'arc-top-turned.ts': `draw([5.6326, 0]).hLine(16.478).tangentArc(3.3171, p.x + 22).hLineTo(5.6326).close().sketchOnPlane('XZ')
    .revolve().shell(0.39033, (f) => f.inPlane('XY', p.x + 22))`,
  // The axis lies along y of this sketch, and is no wall that the shell moves.
  'turned-zx.ts': `draw([0, 0]).vLine(5).hLine(12).vLineTo(0).close().sketchOnPlane('ZX').revolve()
    .shell(p.x + 2, (f) => f.inPlane('XY', 12))`,
  // The corner of its arc and the opened face moves along the arc by less than a wall that moves too would have it.
  'arc-flare.ts': `draw([0, 0]).hLine(p.x + 12).vLine(5).tangentArc(4.5, 6.5).hLineTo(0).close().sketchOnPlane('XZ').extrude(9)
    .shell(2.4, (f) => f.inPlane('XY', 11.5))`,
  // Nothing of it is level: the shell opens no face and leaves its hollow alone, without the torus outside.
  'no-face.ts': `draw([25.5177, 21.8017]).lineTo([9.7153, p.x + 18.0903]).tangentArc(10.456, -p.x - 12.7453).close()
    .sketchOnPlane('XZ').revolve().shell(1.3576, (f) => f.inPlane('XY', 0))`,
  // The corner at (60, 0) turns by 0.004 radians, and the walls beside it are flat.
  'slight-plane.ts': `draw([0, 0]).hLine(60).lineTo([120, 0.24 - p.x]).vLineTo(80).hLineTo(0).close().sketchOnPlane()
    .extrude(40).shell(10, (f) => f.inPlane('XY', 40))`,
  // A tube with a bore of 1 mm, whose wall is hollowed from below: the hollow's own hollow is wider than the bore.
  'shell-twice.ts': `draw([0, 0]).hLine(5).vLine(20).hLineTo(0).close().sketchOnPlane('XZ').revolve()
    .shell(4, (f) => f.parallelTo('XY')).shell(p.x + 0.5, (f) => f.inPlane('XY', 0))`,
  'thin-cup.ts': `drawRoundedRectangle(40, 30, 8).sketchOnPlane().extrude(10).shell(1 - p.x, (f) => f.inPlane('XY', 10))`,
  // The kernel takes a corner under 0.1 radians for a smooth join where a face beside it is round.
  'slight-turned.ts': `draw([0, 0]).hLine(14).lineTo([16, 15]).lineTo([p.x + 14, 30]).hLineTo(0).close()
    .sketchOnPlane('XZ').revolve().shell(1, (f) => f.inPlane('XY', 30))`,
  // The step is lower than the wall is thick: the kernel leaves out the hollow until it is higher.
  'low-step.ts': `draw([4, 0]).hLineTo(20).vLine(p.x + 0.5).line(5, 2).vLineTo(16).hLineTo(4).close()
    .sketchOnPlane('XZ').revolve().shell(1, (f) => f.inPlane('XY', 16))`,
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
  // The same with a pocket, whose edges end nowhere.
  'fillet-box-pocket.ts': `drawRectangle(60, 40).sketchOnPlane().extrude(20)
    .cut(drawCircle(8).sketchOnPlane().extrude(30).translate([p.y, 0, p.x + 10]))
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
  'chamfer-when.ts': `drawCircle(30).sketchOnPlane().extrude(20)
    .cut(drawCircle(p.y + 12).sketchOnPlane().extrude(30).translate([0, 0, p.x + 9]))
    .chamfer(1, (e) => e.when(({ element }) => element.pointAt(0.5).z > 16))`,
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
  // A reentrant corner, and edges round a hole; and two chamfers that lie in one plane, far apart.
  'chamfer-plate.ts': `draw([0, 0]).hLine(50).vLine(20).hLine(-30).vLine(20).hLineTo(0).close().sketchOnPlane()
    .extrude(p.y + 10).cut(drawCircle(4).translate(p.x + 10, 10).sketchOnPlane().extrude(30))
    .chamfer(2, (e) => e.inPlane('XY', p.y + 10))`,
  // A triangle where three edges stand out: 2 mm along each.
  'chamfer-all.ts': `drawRectangle(p.x + 40, 30).sketchOnPlane().extrude(p.y + 20).chamfer(2)`,
  'chamfer-twice.ts': `drawRectangle(40, 30).sketchOnPlane().extrude(p.x + 20).chamfer(1, (e) => e.inPlane('XY', p.x + 20))
    .chamfer(1.5, (e) => e.inPlane('XY'))`,
  // The kernel carries the chamfer of a straight edge on along the arcs, as cones.
  'chamfer-round.ts': `drawRoundedRectangle(p.x + 40, 30, 6).sketchOnPlane().extrude(10)
    .chamfer(2, (e) => e.ofCurveType('LINE'))`,
  'chamfer-lean.ts': `draw([0, 0]).hLineTo(p.x + 6).lineTo([8, 12]).hLineTo(0).close().sketchOnPlane('XZ').revolve()
    .chamfer(2, (e) => e.inPlane('XY'))`,
  'chamfer-tube.ts': `makeCylinder(20, 10).cut(makeCylinder(p.x + 8, 10)).chamfer(2)`,
  'chamfer-step.ts': `draw([0, 0]).hLineTo(16).vLineTo(6).hLineTo(p.x + 9).vLineTo(14).hLineTo(0).close().sketchOnPlane('XZ')
    .revolve().chamfer(1, (e) => e.ofCurveType('CIRCLE'))`,
  // Two edges of a chamfer, or of a fillet, cross farther from a corner than it is wide.
  'chamfer-corner.ts': `drawCircle(20).sketchOnPlane().extrude(10)
    .cut(drawRectangle(8, 8).translate(p.x, p.x).sketchOnPlane('XY', -1).extrude(20))
    .chamfer(2, (e) => e.inPlane('XY', 10))`,
  'chamfer-beside.ts': `drawRectangle(60, 60).sketchOnPlane().extrude(10).cut(drawRectangle(20, 20).sketchOnPlane('XY', -5).extrude(40))
    .chamfer(3, (e) => e.inPlane('XY', 10)).cut(drawCircle(3).translate(p.x + 18, p.x + 18).sketchOnPlane('XY', -5).extrude(40))`,
  // One that ends on a wall at an angle runs on past the corner, to where it meets that wall.
  'chamfer-run-out.ts': `draw([-20, -20]).hLine(30).line(38.7, 10.1).vLineTo(50).hLineTo(-20).close().sketchOnPlane()
    .extrude(10).cut(drawCircle(0.6).translate(13.7, p.x - 14.6).sketchOnPlane('XY', -5).extrude(40))
    .chamfer(3, (e) => e.inPlane('XY', 10).inPlane('XZ', 20))`,
  // A slot out through that wall, whose sides are square to the chosen edge: the edge between the two holds it.
  'chamfer-run-out-slot.ts': `draw([-20, -20]).hLine(30).line(38.7, 10.1).vLineTo(50).hLineTo(-20).close().sketchOnPlane()
    .extrude(10).cut(drawRectangle(1, 30).translate(p.x + 24, -25).sketchOnPlane('XY', -5).extrude(40))
    .chamfer(3, (e) => e.inPlane('XY', 10).inPlane('XZ', 20))`,
  // Blends of a solid that is moved after: the table has their faces where the moves leave them.
  'chamfer-moved.ts': `drawRectangle(p.x + 40, 30).sketchOnPlane().extrude(10).chamfer(2, (e) => e.inPlane('XY', 10))
    .rotate(30, [1, 2, 3], [0, 0, 1]).translate([p.x, 5, 3])`,
  'chamfer-moved-tool.ts': `drawRectangle(90, 90).sketchOnPlane().extrude(10).fuse(drawRectangle(p.x + 20, 30).sketchOnPlane()
    .extrude(20).chamfer(2, (e) => e.inPlane('XY', 20)).translate([p.x, 5, 3])).mirror('YZ', [p.x + 9, 0, 0])`,
  'fillet-moved.ts': `drawRectangle(p.x + 40, 30).sketchOnPlane().extrude(10).fillet(3, (e) => e.inDirection('Z'))
    .translate([p.x, 5, 3]).mirror('XY')`,
  // The second takes an edge of the first, and its plane comes to hold one.
  'chamfer-again.ts': `drawRectangle(40, 30).sketchOnPlane().extrude(p.x + 20).chamfer(2, (e) => e.inPlane('XY'))
    .chamfer(1, (e) => e.inPlane('XY'))`,
  'chamfer-then-plane.ts': `drawRectangle(40, 30).sketchOnPlane().extrude(20).chamfer(p.x + 2, (e) => e.inPlane('XY', 20))
    .fuse(makeCylinder(4, 12, [40, 0, 0])).chamfer(0.5, (e) => e.inPlane('XY', 12))`,
  'chamfer-shell.ts': `makeCylinder(20, p.x + 20).chamfer(2, (e) => e.inPlane('XY')).shell(1, (f) => f.inPlane('XY', p.x + 20))`,
  // The edges that two fillets leave cross farther from a corner than the radius, and one runs out on a wall at an angle.
  'fillet-corner.ts': `drawCircle(20).sketchOnPlane().extrude(10)
    .cut(drawRectangle(8, 8).translate(p.x, p.x).sketchOnPlane('XY', -1).extrude(20))
    .fillet(2, (e) => e.inPlane('XY', 10))`,
  'fillet-run-out.ts': `draw([-20, -20]).hLine(30).line(38.7, 10.1).vLineTo(50).hLineTo(-20).close().sketchOnPlane()
    .extrude(10).cut(drawCircle(0.6).translate(p.x + 18.3, p.y - 14.6).sketchOnPlane('XY', -5).extrude(40))
    .fillet(3, (e) => e.inPlane('XY', 10).inPlane('XZ', 20))`,
  // Nothing says where the middle of a straight edge is.
  'fillet-when-box.ts': `drawRectangle(p.x + 40, 30).sketchOnPlane().extrude(20)
    .fillet(1, (e) => e.when(({ element }) => element.pointAt(0.5).z > p.y + 19))`,
  // The table's writer leaves out a trim that is short for its face: 0.08 mm on 800, 0.06 on 600.
  'large-hollow.ts': `draw([0, 0]).hLine(800).line(p.x + 12, p.x + 12).line(-60, 400).hLineTo(0).close().sketchOnPlane()
    .extrude(200).shell(12, (f) => f.inPlane('XY', 200))`,
  'large-hole.ts': `drawRectangle(600, 500).cut(drawCircle(4 - p.x)).sketchOnPlane().extrude(20)`,
  'thin-pin.ts': `makeCylinder(300, 20).fuse(makeCylinder(4 - p.x, 40))`,
  'large-notch.ts': `makeCylinder(20, 600).cut(makeBaseBox(90, 90, 50).translate([55, 0, 598 + p.x]))`,
  // On a line 0.02 mm long the kernel tells less of a slope than on a long one.
  'short-lean.ts': `draw([0, 0]).hLine(10).vLine(5).line(0.01 - p.x, 0.02).line(2, 3).hLineTo(0).close()
    .sketchOnPlane('XZ').revolve()`,
  // The cone of the hollow has its point of reference past its tip: a radius under zero, which no table has.
  'cone-point.ts': `draw([0, 0]).hLine(p.x + 14.5).lineTo([10.8, 19.6]).hLineTo(0).close().sketchOnPlane('XZ').revolve()
    .shell(2.8, (f) => f.inPlane('XY', 19.6))`,
  // The kernel leaves the wall of a cup in two where a side comes 0.001 mm near its seam.
  'seam-tab.ts': `drawCircle(4).sketchOnPlane().extrude(7).shell(0.3, (f) => f.inPlane('XY', 7))
    .fuse(makeBaseBox(8, 2, 1).translate([4, 0.95 + p.x, 6.7]))`,
  // The second shell gives up its hollow, while the first still has all its walls.
  'double-shell.ts': `draw([0, 0]).hLineTo(p.x + 100).vLineTo(50).tangentArcTo([150, 200]).hLineTo(0).close()
    .sketchOnPlane('XZ').revolve().shell(4, (f) => f.parallelTo('XY')).shell(8, (f) => f.inPlane('XY'))`,
  // A side of the hollow is little longer than the corner beside it moves, and the kernel draws a spur there.
  'short-spur.ts': `draw([-0.65, 0]).lineTo([p.x - 0.3165, -0.4]).lineTo([0.4165 - p.x, -0.1835 - p.x]).lineTo([p.x + 0.4335, 0])
    .closeWithMirror().sketchOnPlane().extrude(0.28).shell(0.2165 - p.x, (f) => f.inPlane('XY', 0.28))`,
  // A slab beside the solid that is cut with it: from 0.001 mm the kernel turns it over and returns nothing.
  'thin-tool.ts': `makeBaseBox(210, 200, 50).cut(makeBaseBox(240, p.x + 1, 160).translate([0, 0, 80]))`,
  // A hole that ends on the floor of a box: both have an end there, and the floor reaches past the hole.
  'floor-hole.ts': `drawRectangle(40, 30).sketchOnPlane().extrude(12).shell(2, (f) => f.inPlane('XY', 12))
    .fuse(drawCircle(4).translate(p.x, 0).sketchOnPlane('XY', 1).extrude(6))
    .cut(drawCircle(2).translate(p.x, 0).sketchOnPlane('XY', 2).extrude(20))`,
  // Two hollows of one shell, on the two sides of a wall of the shell before.
  'double-hollow.ts': `draw([0, 0]).hLineTo(30).vLineTo(40).hLineTo(0).close().sketchOnPlane('XZ').revolve()
    .shell(4, (f) => f.parallelTo('XY')).shell(p.x + 1, (f) => f.inPlane('XY'))`,
  'double-hollow-moved.ts': `makeCylinder(30, 40).shell(4, (f) => f.parallelTo('XY')).translate([5, 0, 0])
    .shell(p.x + 1, (f) => f.inPlane('XY')).translate([0, 0, 5])`,
  // A bore whose face is a few steps of the table wide, 466 mm from the origin.
  'far-pipe.ts': `makeBaseBox(1000, 1000, 20).fuse(drawCircle(20).cut(drawCircle(p.x + 1)).translate(466.234, 450)
    .sketchOnPlane('XY', 20).extrude(100))`,
  // The blend of a hole is outside its wall.
  'hole-by-blend.ts': `drawCircle(80).sketchOnPlane().extrude(20).cut(makeCylinder(20, 50, [0, 0, -5]))
    .fillet(4, (e) => e.inPlane('XY')).cut(makeCylinder(5, 50, [p.x + 45, 0, -5]))`,
  'post-by-blend.ts': `drawCircle(80).sketchOnPlane().extrude(20).cut(makeCylinder(20, 50, [0, 0, -5]))
    .fillet(4, (e) => e.inPlane('XY', 20)).fuse(makeCylinder(5, 50, [p.x + 45, 0, 5]))`,
  // Two fillets of 3 mm on a wall of 5 mm: the kernel hands over a solid that is not closed.
  'open-base.ts': `draw([0, 0]).hLineTo(17).vLineTo(p.x + 5).hLineTo(0).close().sketchOnPlane('XZ').revolve().fillet(3)`,
  'open-step.ts': `draw([0, 0]).hLineTo(17).vLineTo(p.x + 5).hLineTo(10).vLineTo(25).hLineTo(0).close()
    .sketchOnPlane('XZ').revolve().fillet(3, (e) => e.parallelTo('XY'))`,
  // An arc whose point between comes to its end.
  'arc-end.ts': `draw([60, 0]).hLineTo(180 + p.x).threePointsArcTo([140 - p.x, 160], [200, 100 - p.x]).hLineTo(60).close()
    .sketchOnPlane('YZ').revolve()`,
  'arc-end-turned.ts': `draw([0, 0]).hLineTo(16).threePointsArcTo([13 + p.x, 17], [20, 10 + p.x]).hLineTo(0).close()
    .sketchOnPlane('XZ').revolve()`,
  'arc-start.ts': `draw([0, 0]).hLine(20).threePointsArcTo([20, 16], [22 - p.x, 2 - p.x]).hLineTo(0).close()
    .sketchOnPlane().extrude(5)`,
  // Blends of 4.6 mm on the two rims of an end that is 9 mm wide, and of 3.7 mm where the hollow has walls of its own:
  // the kernel hands over a solid that is closed, and another one than where there is room.
  'full-end.ts': `draw([4, 0]).hLineTo(13).vLineTo(9).hLineTo(4).close().sketchOnPlane('XZ').revolve()
    .fillet(p.x + 4.6, (e) => e.parallelTo('XY'))`,
  'full-end-hollow.ts': `draw([4, 0]).hLineTo(13).lineTo([14, 9]).hLineTo(4).close().sketchOnPlane('XZ').revolve()
    .shell(1.4, (f) => f.inPlane('XY', 20)).fillet(p.x + 3.7, (e) => e.parallelTo('XY'))`,
  // The same with room at the base, on an end and on a wall, on one that leans, and with a second fillet.
  'roomy-end.ts': `draw([4, 0]).hLineTo(p.x + 13).vLineTo(12).hLineTo(4).close().sketchOnPlane('XZ').revolve()
    .fillet(3, (e) => e.parallelTo('XY'))`,
  'roomy-wall.ts': `draw([0, 0]).hLineTo(17).lineTo([16, p.x + 9]).hLineTo(0).close().sketchOnPlane('XZ').revolve().fillet(3)`,
  'roomy-twice.ts': `draw([0, 0]).hLineTo(17).vLineTo(p.x + 9).hLineTo(0).close().sketchOnPlane('XZ').revolve()
    .fillet(3, (e) => e.inPlane('XY')).translate([0, 0, 1]).fillet(2, (e) => e.inPlane('XY', p.x + 10))`,
  // A wall that leans by 0.1 in 2.6, in a shell that opens no face, and then a shell on the end of its hollow.
  'lean-hollow.ts': `draw([0, -0.15]).hLineTo(1.15).lineTo([1.05, 2.4]).hLineTo(0).close().sketchOnPlane('YZ').revolve()
    .shell(0.25, (f) => f.inPlane('XY')).shell(p.x + 0.1, (f) => f.inPlane('XY', 2.15))`,
  // Two walls in one plane, whose border is where the outline has a point: at the height of a hole at `x` = 0 alone, or
  // of the middle of another part.
  'border.ts': `draw([0, 0]).hLine(20).vLine(10).vLine(10).hLine(-20).close().cut(drawCircle(3).translate(10, p.x + 10))
    .sketchOnPlane().extrude(5)`,
  'border-parts.ts': `[draw([0, 0]).hLine(20).vLine(10).vLine(10).hLine(-20).close().sketchOnPlane().extrude(5),
    makeBaseBox(10, p.x * 2 + 20, 4).translate([60, 0, 0])]`,
  'border-moves.ts': `draw([0, 0]).hLine(20).vLine(p.x + 10).vLine(10 - p.x).hLine(-20).close()
    .cut(drawCircle(3).translate(10, 10)).sketchOnPlane().extrude(5)`,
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
  'plain-box.ts': `makeBox([0, 3, 0], [p.x + 10, -20, 30])`,
  'turned-hole.ts': `drawRectangle(60, 40).sketchOnPlane().extrude(20).cut(drawCircle(4).sketchOnPlane().extrude(90)
    .rotate(90, [0, 0, 5], [1, 0, 0]).translate([p.x, 50, 5]))`,
  'solid-mirror.ts': `draw([5, 0]).hLine(20).line(4, 9).tangentArc(-9, 3).close().sketchOnPlane().extrude(p.x + 6)
    .mirror('YZ', [p.x, 0, 0])`,
  'side-by-side.ts': `makeCompound([makeBox([0, 0, 0], [5, 5, p.x + 5]), makeBox([20, 0, 0], [25, 5, 9])])`,
  'drilled.ts': `drawRectangle(60, 40).sketchOnPlane().extrude(8).cutAll([-20, p.x, 20].map((x) =>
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
  // At `b` = 0.5595617 the solves of two corners of the hollow end a little off: with less asked of them it was drawn.
  'nearly-tangent.ts': `
    import { draw } from 'replicad';
    export const defaultParams = { a: 0.35, b: 0.65 };
    export default (p: typeof defaultParams) =>
      draw([0.6, 0.25])
        .threePointsArcTo([-0.7 + p.b, 0.4], [-0.104766 + p.a, 0.195354])
        .threePointsArcTo([-0.8, -0.25 + p.a], [0.134766 - p.b, 0.124815 + p.a])
        .lineTo([-0.3, -0.4]).lineTo([0.55, -0.875 + p.b / 2]).close()
        .sketchOnPlane('XY').extrude(0.6).shell(0.15, (f) => f.parallelTo('XY'));
  `,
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
      `import { draw, drawCircle, drawPolysides, drawRectangle, drawRoundedRectangle, makeBaseBox, makeBox, makeCompound,
         makeCylinder, makeSphere }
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

  it('should leave a drag to the kernel where the solve of a corner is not done, and draw it just before', async () => {
    const artifact = (await artifactOf('nearly-tangent.ts')) as TracedArtifact;
    expect(planPreview(artifact, { '/b': 0.5595616904896389 })).toMatchObject({
      lane: 'kernel',
      causes: [11, 16].map((vertex) => ({
        source: 'solve',
        name: `part 0 vertex ${String(vertex)}: Gauss-Newton residual < 4e-11 mm`,
      })),
    });
    expect(planPreview(artifact, { '/b': 0.5596 }).lane).toBe('program');
    const fresh = readFaceTable(await contentOf('nearly-tangent.ts', { b: 0.5596 }, false));
    expect(fresh.ok && checkArrivedTable(artifact, { '/b': 0.5596 }, fresh.value)).toMatchObject({ outcome: 'agrees' });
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
    ['upright.ts', 'a line of a turned solid leans too little for the kernel to tell', 1.9995],
    ['closed-neck.ts', 'the hollow of a shell gets under 0.001 wide in a neck', 0.6996],
    ['closed-neck-below.ts', 'the hollow of a shell that is opened below closes in a neck', 0.71],
    ['closed-ring.ts', 'the hollow of a turned shell gets too thin for the kernel', 2.9995],
    ['two-shells.ts', 'the shell of one part gets room, where only the other part has a hollow at the base', 3],
    ['two-shells-group.ts', 'the same in one compound', 3],
    ['two-shells-nested.ts', 'the same in a compound of a compound', 3],
    ['two-shells-moved.ts', 'the same in a compound that was mirrored, turned and moved', 3],
    ['two-shells-fuse.ts', 'the same in a fuse', 1],
    ['two-shells-group-fuse.ts', 'the same in a compound, after a fuse', 1],
    ['unshelled-group.ts', 'the kernel leaves a solid whole, where others have a wall for each side of its hollow', 2],
    ['trays-other-ends.ts', 'no face tells which of two trays in one place it is of', 3],
    ['square-rim.ts', 'a wall comes to stand square on the opened face', 4.98],
    ['short-side.ts', 'the kernel joins two corners of a hollow', 4.5455],
    ['flat-arc.ts', 'an arc sweeps too little for the kernel', 2.995],
    ['flat-hollow.ts', 'an arc of a hollow sweeps too little for the kernel', 2.95],
    ['flat-turned.ts', 'an arc of a turned shell sweeps too little for the kernel', 0.3555],
    ['flat-turned-hollow.ts', 'an arc of the hollow of a turned shell sweeps too little for the kernel', 2.95],
    ['flat-ring.ts', 'a turned arc gets flat', 2.999997],
    ['flat-sliver.ts', 'an arc is too flat for a narrow face', 0.8596],
    ['arc-rim.ts', 'the kernel does not lengthen an arc to the opened face', 1.9],
    ['arc-rim-wall.ts', 'an arc of a thicker wall does not reach the opened face', 1.5],
    ['arc-rim-turned.ts', 'a turned arc does not reach the opened face', 1.5],
    ['thin-rim.ts', 'a thin wall meets the face its arc touches at two circles', -0.978],
    ['thin-rim.ts', 'the same with the thinnest wall', -1.218],
    ['thin-rim.ts', 'the same just within the reach of the kernel', -0.6318],
    ['thin-rim-base.ts', 'the wall meets that face twice at the base', -6.243294],
    ['thin-rim-fillet.ts', 'the wall round a fillet meets the face beside it twice', -3.67535],
    ['thin-rim-under.ts', 'a hollow under an arc meets the face beside it twice', 3],
    ['cut-blend.ts', 'the opened face cuts the offset of a fillet that is just no ring', 0.5001],
    ['cut-blend.ts', 'the same with a thick wall', 7.5],
    ['cut-blend-base.ts', 'the offset of a fillet is cut and no ring at the base', -7.6],
    ['cut-arc.ts', 'the opened face cuts the offset of an arc that is no ring', 1],
    ['cut-arc-base.ts', 'the offset of an arc is cut and no ring at the base', 1],
    ['cut-belt.ts', 'two opened faces cut the offset of an arc that is no ring', 0.6],
    ['swept-arc.ts', 'the offset of an arc is no ring, though nothing cuts it', 0.5],
    ['swept-arc.ts', 'the same with a thick wall', 7.5],
    ['bulge-arc.ts', 'the offset of an arc just comes to its axis', 1],
    ['bulge-arc.ts', 'the offset of an arc goes past its axis', 1.01],
    ['bulge-arc.ts', 'the same with a thick wall', 4],
    ['bulge-wall.ts', 'the wall beside an arc comes to the axis', 1.01],
    ['hollow-seam.ts', 'a cut comes to the seam of a hollow', -0.1991],
    ['hollow-seam.ts', 'the same just out of reach of the table', -0.19985],
    ['flat-cone.ts', 'a cone gets as good as flat', 479.9998999],
    ['hidden-join.ts', 'a round corner of a hollow comes out of a hole that had it', 0.23],
    ['hidden-join.ts', 'the same with more of it out', 0.5],
    ['hidden-corner.ts', 'the sharp corner of a hollow comes out of a hole that had it', -0.25],
    ['cut-ball.ts', 'a wall comes near the centre of a ball', 4],
    ['cut-cone.ts', 'the hollow of a cone comes to its tip', 2.8],
    ['arc-rim-below.ts', 'an arc of an outline drawn clockwise does not reach the opened face', 1.15],
    ['arc-top.ts', 'an arc hardly reaches the opened face', 0.7995],
    ['arc-top-turned.ts', 'an arc meets the opened face at a slight angle', 4.93],
    ['no-face.ts', 'a shell opens no face', 3],
    ['slight-plane.ts', 'a corner between flat walls turns too little for the kernel', 0.14],
    ['thin-cup.ts', 'a wall gets thinner than the tolerance of the kernel', 0.9995],
    ['slight-turned.ts', 'a corner of a turned shell turns too little for the kernel', 3],
    ['low-step.ts', 'the kernel loses the hollow at the base', 2],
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
    ['fillet-box-pocket.ts', 'an edge comes into the box of a finder', 5.01],
    ['box-depth.ts', 'an edge is in a box, but nearly on its side', 4.9995],
    ['box-depth-across.ts', 'a wall is in a box, but nearly on its side', 4.9995],
    ['box-depth-revolved.ts', 'a circle is in a box, but nearly on its side', 4.9995],
    ['slight-round.ts', 'an arc gets too small for the kernel', 3.999],
    ['slight-hole.ts', 'a circle gets too small for the kernel', 3.995],
    ['slight-side.ts', 'an edge gets too short for the kernel', 4.9995],
    ['fillet-side.ts', 'a blend comes to have no room', -7.51],
    ['fillet-twice.ts', 'no guard says what a second fillet does', 3],
    ['chamfer-all.ts', 'two chamfers of one wall meet', -36.01],
    ['chamfer-twice.ts', 'a chamfer comes to the next one', -17.5],
    ['chamfer-lean.ts', 'a chamfer comes to the axis', -3.995],
    ['chamfer-tube.ts', 'the chamfers of two walls meet on a ring', 8.01],
    ['chamfer-step.ts', 'the chamfer at the foot of a step comes to the one round it', 5.01],
    ['chamfer-corner.ts', 'the edges of a chamfer cross on the edge of another', 6.73],
    ['chamfer-beside.ts', 'a hole comes to where the edges of a chamfer cross', -2.01],
    ['chamfer-run-out.ts', 'a hole comes to where a chamfer runs out on a wall at an angle', -1.81],
    ['chamfer-run-out-slot.ts', 'a slot comes to where a chamfer runs out', -2.02],
    ['chamfer-again.ts', 'no guard says what a chamfer of a chamfer does', 1],
    ['chamfer-then-plane.ts', 'a chamfer grows past the plane of the next one', 6.01],
    ['chamfer-shell.ts', 'no guard says what a shell of a chamfer does', 1],
    ['fillet-shell.ts', 'no guard says what a shell of a rounded solid does', 3],
    ['fillet-when-box.ts', 'the lift has no rule for what a callback asks', 3],
    ['fillet-when.ts', 'a callback comes to keep another edge', 3.01],
    ['chamfer-when.ts', 'a callback comes to keep another edge', 3.01],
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
    ['hole.ts', 'a hole reaches a side of the plate', 14.9999],
    ['hole.ts', 'a hole crosses a side of the plate', 18],
    ['holes.ts', 'two holes touch', -4],
    ['hole-in-hole.ts', 'a hole comes out of a larger one', 4.0001],
    ['hole-round.ts', 'a hole reaches the round corner of the plate', 10.001],
    ['notch-flush.ts', 'a side of a notch comes to a side of the plate', 9.9999],
    ['notch-flush.ts', 'a notch passes the corner of the plate', 12],
    ['hole-flush.ts', 'a side of the hole is on a side of the plate at the base', -3],
    ['post-over-hole.ts', 'a post sinks into a hole of the plate', -2],
    ['hole-tool.ts', 'no guard says what a tool with a hole leaves', 0.5],
    ['arc-three.ts', 'an arc turns the other way', -4],
    ['arc-three.ts', 'an arc is nearly flat', -2.999],
    ['arc-to.ts', 'an arc turns the other way', -9],
    ['arc-to.ts', 'an arc grows past a quarter', 4.1],
    ['arc-flattest.ts', 'an arc is too flat for the 32-bit words of the table', 0.2],
    ['arc-sliver.ts', 'an arc is too flat for a narrow face', 0.8596],
    ['box.ts', 'a pocket reaches through a box', -4.0001],
    ['box.ts', 'a pocket leaves a box', 8],
    ['rib.ts', 'a rib gets higher than the wall it leans on', 10.01],
    ['slant.ts', 'a slanted side leaves through another side of the plate', 19],
    ['nearly-one.ts', 'the kernel makes one side of two', -3.999],
    ['one-arc.ts', 'the kernel makes one arc of two', 1],
    ['half-circle.ts', 'a hole reaches a round end', -6],
    ['turned-bolt.ts', 'a hole comes to the slope of a turned solid', 2.0001],
    ['keyway.ts', 'the kernel does not join a bore across its seam', -2.2],
    ['sunk.ts', 'a hole comes into a turned boss', 2],
    ['full-ring.ts', 'the kernel may lose a ring', 1],
    ['shell-post.ts', 'a post is nearer to a wall of a shell than its corners are exact', 14.9985],
    ['shell-post.ts', 'a post sinks into a wall of a shell', 16],
    ['fillet-tab.ts', 'a tab comes to the blend of a lid', 8.01],
    ['blend-shell.ts', 'the kernel offsets a blend that is no ring', 1.61],
    ['nearly-slot.ts', 'a slot gets a side at its ends', 0.5],
    ['moved-lid.ts', 'a tab comes to the blend of a lid that was moved', 6.01],
    ['hexagon.ts', 'a cylinder reaches the sides of a hexagon', -4.3],
    ['large-hollow.ts', 'a side of a hollow gets too short for its face in the table', -4.17],
    ['large-hole.ts', 'a hole gets too small for its face in the table', 3.98],
    ['thin-pin.ts', 'a pin gets too thin for the face it stands on', 3.98],
    ['large-notch.ts', 'a notch gets too low for its cylinder in the table', 1.98],
    ['short-lean.ts', 'a short line leans too little for the kernel to tell', 0.00996],
    ['cone-point.ts', 'a cone gets a radius under zero where its table says it', -12.2],
    ['seam-tab.ts', 'a side comes to the seam of a cup', 0.0495],
    ['short-spur.ts', 'a side of a hollow gets as short as its corner moves', -0.0028],
    ['thin-tool.ts', 'a tool beside the solid gets too thin for the kernel', -0.999],
    ['double-shell.ts', 'a second shell makes no hollow', 20],
    ['double-hollow.ts', 'two hollows of one shell come together', 0.9997],
    ['double-hollow-moved.ts', 'two hollows of one moved shell come together', 0.9997],
    ['far-pipe.ts', 'a bore gets too small for the numbers of the table', -0.95],
    ['hole-by-blend.ts', 'a hole comes into the blend of another', -16.5],
    ['post-by-blend.ts', 'a post comes into the blend of a hole', -16.5],
    ['open-base.ts', 'the base is not closed', 5],
    ['open-step.ts', 'the base is not closed below a step', 5],
    ['arc-end.ts', 'the point between comes to the end of its arc', -59.999986],
    ['arc-end-turned.ts', 'the point between comes to the end of an arc that turns', 6.99999999],
    ['arc-start.ts', 'the point between comes to the start of its arc', 1.9999999],
    ['full-end.ts', 'two blends have no room on an end at the base', -3],
    ['full-end-hollow.ts', 'two blends have no room on an end over a hollow at the base', -2.1],
    ['roomy-end.ts', 'two blends come together on an end', -3.1],
    ['roomy-wall.ts', 'two blends come together on a wall', -3.1],
    ['roomy-twice.ts', 'two fillets come together on a wall', -4.1],
    ['lean-hollow.ts', 'the rim of a hollow leans too little for the next shell', -0.0841],
    ['lying.ts', 'a lying hole reaches a side', 6],
    ['lying-blind.ts', 'a blind hole breaks through', 5],
    ['sagitta.ts', 'an arc through a point comes to bend the other way', 5],
    ['drilled.ts', 'two holes of one cut come together', 15],
    ['turned-hole.ts', 'a turned tool comes to a side', 28],
    ['common.ts', 'a side of one solid comes into the other', 11],
    ['common-ends.ts', 'an end of one solid comes into the other', -1],
    ['ball-in-box.ts', 'no guard says how a ball meets a wall', 0.5],
    ['three-points.ts', 'an arc through a point grows past a quarter point', 4],
    ['ball.ts', 'the lift has no rule for the ends of a ball', 1],
    ['poles.ts', 'nothing says where the edges of a free-form side go', 1],
    ['turning-tool.ts', 'no guard says what a tool that turns meets', 1],
    ['offset-out.ts', 'an offset out loses a side at the inner corner', 7.995],
    ['offset-out.ts', 'an offset comes to nothing', -1.995],
    ['offset-out.ts', 'an offset goes the other way', -4],
    ['offset-in.ts', 'an offset in loses a side', -3.995],
    ['offset-circle.ts', 'a circle comes to nothing', -6.995],
    ['offset-ring.ts', 'the arcs of an offset come to nothing', -1.995],
    ['offset-lips.ts', 'two sides of an offset come together', 2.0005],
    ['offset-flat-arc.ts', 'the library may take the outline to run the other way', -4],
    ['offset-slight.ts', 'a corner turns too little for the library', -1.992],
    ['offset-slight.ts', 'a corner turns the other way', -4],
    ['offset-tiny-arc.ts', 'rounding takes the sides of an offset apart beside a tiny arc', -4.9998],
    [
      'offset-slight-arc.ts',
      'rounding takes the sides of an offset apart beside an arc of a short chord',
      -0.5986776975,
    ],
    ['offset-holes.ts', 'an offset of several outlines has no rule', 1],
    ['offset-mitre.ts', 'an offset with other joins has no rule', 1],
    ['offset-by-arc.ts', 'an offset that closes a corner beside an arc has no rule', -1],
  ])('should leave %s to the kernel: %s', async (path, _, x) => {
    expect(planPreview(await artifactOf(path), { '/x': x }).lane).not.toBe('program');
  });

  it.each([
    ['thin-shell.ts', 0.5],
    ['large-hollow.ts', -4.13],
    ['large-hole.ts', 3.9],
    ['thin-pin.ts', 3.9],
    ['large-notch.ts', 1.92],
    ['short-lean.ts', 0.0098],
    ['cone-point.ts', -11.9],
    ['seam-tab.ts', 0.045],
    ['floor-hole.ts', 9],
    ['short-spur.ts', -0.001],
    ['thin-tool.ts', -0.997],
    ['double-hollow.ts', 0.995],
    ['double-hollow-moved.ts', 0.995],
    ['far-pipe.ts', -0.5],
    ['hole-by-blend.ts', -15.9],
    ['post-by-blend.ts', -15.9],
    ['arc-end.ts', -59],
    ['arc-end-turned.ts', 6.9],
    ['arc-start.ts', 1.99],
    ['roomy-end.ts', -2.98],
    ['roomy-end.ts', 9],
    ['roomy-wall.ts', -2.9],
    ['roomy-twice.ts', -3.9],
    ['roomy-twice.ts', 9],
    ['border.ts', 3],
    ['border.ts', -2],
    ['border-parts.ts', 3],
    ['border-parts.ts', -2],
    ['border-moves.ts', 5],
    ['border-moves.ts', -5],
    ['dome.ts', 1],
    ['dome.ts', -4],
    ['upright.ts', 1.95],
    ['upright.ts', 2.05],
    ['closed-neck.ts', 0.6994],
    ['closed-neck-below.ts', 0.69],
    ['low-channel.ts', 0.6],
    ['closed-ring.ts', 2.99],
    ['two-hollows.ts', 3],
    ['two-hollows.ts', -3],
    ['two-hollows-group.ts', 3],
    ['two-hollows-group.ts', -3],
    ['two-trays-touch.ts', 9],
    ['tray-and-boss.ts', 3],
    ['square-rim.ts', 4.96],
    ['short-side.ts', 4.535],
    ['flat-arc.ts', 2.96],
    ['flat-hollow.ts', 2.78],
    ['flat-turned.ts', 0.345],
    ['flat-turned-hollow.ts', 2.7],
    ['flat-ring.ts', 2.998],
    ['flat-sliver.ts', 0.4],
    ['arc-rim.ts', 1],
    ['arc-rim-wall.ts', 0.7],
    ['arc-rim-turned.ts', 0.7],
    ['thin-rim.ts', -0.631],
    ['thin-rim.ts', 2],
    ['thin-rim-fillet.ts', -3.29],
    ['cut-blend.ts', 0.499],
    ['cut-arc.ts', 0.499],
    ['cut-belt.ts', 0.49],
    ['swept-blend.ts', 0.5],
    ['swept-blend.ts', 7.5],
    ['swept-arc.ts', 0.499],
    ['bulge-arc.ts', 0.99],
    ['bulge-wall.ts', 0.98],
    ['hollow-seam.ts', -0.1988],
    ['flat-cone.ts', 479.999],
    ['hidden-join.ts', 0.21],
    ['hidden-corner.ts', -0.19],
    ['level-cut.ts', 1],
    ['level-cut.ts', 9.9],
    ['cut-ball.ts', 3.5],
    ['cut-cone.ts', 2.6],
    ['arc-rim-below.ts', 1],
    ['short-edge.ts', 5],
    ['arc-top.ts', 0.755],
    ['arc-top-turned.ts', 1],
    ['turned-zx.ts', 2],
    ['arc-flare.ts', -3],
    ['arc-flare.ts', 1],
    ['slight-plane.ts', 0.05],
    ['shell-twice.ts', 1.2],
    ['thin-cup.ts', 0.998],
    ['slight-turned.ts', 2.45],
    ['fillet-slight.ts', 2],
    ['tray-twice.ts', 9],
    ['slot.ts', 9],
    ['arc-shell.ts', 1],
    ['slot-revolved.ts', 9],
    ['finder-max.ts', -8.8],
    ['level-parts.ts', -8.8],
    ['fillet-box.ts', 4.99],
    ['fillet-box.ts', -9],
    ['chamfer-plate.ts', 1.9],
    ['chamfer-plate.ts', -1.9],
    ['chamfer-all.ts', -35.9],
    ['chamfer-all.ts', 60],
    ['chamfer-twice.ts', -17.4],
    ['chamfer-twice.ts', 9],
    ['chamfer-round.ts', 9],
    ['chamfer-round.ts', -23.9],
    ['chamfer-lean.ts', -3.98],
    ['chamfer-lean.ts', 5],
    ['chamfer-tube.ts', 7.9],
    ['chamfer-tube.ts', -7.9],
    ['chamfer-step.ts', 4.9],
    ['chamfer-step.ts', -7.9],
    ['chamfer-corner.ts', 6.72],
    ['chamfer-corner.ts', -6.72],
    ['chamfer-beside.ts', -1.9],
    ['chamfer-run-out.ts', -1.79],
    ['chamfer-run-out.ts', 9],
    ['chamfer-run-out-slot.ts', -1.95],
    ['chamfer-run-out-slot.ts', 9],
    ['chamfer-moved.ts', -25],
    ['chamfer-moved.ts', 40],
    ['chamfer-moved-tool.ts', -9],
    ['chamfer-moved-tool.ts', 15],
    ['fillet-moved.ts', -25],
    ['fillet-moved.ts', 40],
    ['chamfer-then-plane.ts', 5.9],
    ['fillet-box-pocket.ts', 4.99],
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
    ['chamfer-when.ts', 2.99],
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
    ['hole.ts', 14.99],
    ['hole.ts', -14.99],
    ['holes.ts', 9],
    ['hole-in-hole.ts', 3.99],
    ['hole-round.ts', 5.9],
    ['notch-flush.ts', 9.97],
    ['notch-flush.ts', -19.97],
    ['post-by-hole.ts', -2],
    ['moved-twice.ts', 12],
    ['moved-twice.ts', -7],
    ['arc-three.ts', -2.9],
    ['arc-three.ts', 4],
    ['arc-to.ts', -7.5],
    ['arc-to.ts', 3.9],
    ['arc-flattest.ts', 0.1],
    ['arc-sliver.ts', 0.4],
    ['box.ts', 7.9],
    ['box.ts', -3.99],
    ['rib.ts', 9.9],
    ['rib.ts', -10],
    ['slant.ts', 14.9],
    ['slant.ts', -9],
    ['nearly-one.ts', -3.7],
    ['nearly-one.ts', 9],
    ['one-arc.ts', 1.001],
    ['half-circle.ts', -5.9],
    ['half-circle.ts', 5],
    ['turned-bolt.ts', 1.99],
    ['turned-bolt.ts', -2],
    ['keyway.ts', -1.9],
    ['keyway.ts', 5],
    ['shell-post.ts', 14.99],
    ['fillet-tab.ts', 7.9],
    ['blend-shell.ts', 1.59],
    ['round-slot.ts', 3],
    ['round-slot.ts', -3],
    ['moved-lid.ts', 5.9],
    ['hexagon.ts', -4.2],
    ['hexagon.ts', 20],
    ['lying.ts', -5.9],
    ['lying-blind.ts', 4.9],
    ['polygon.ts', 15],
    ['sagitta.ts', -3],
    ['three-points.ts', -2],
    ['tangent-to.ts', 5],
    ['scaled.ts', 1.5],
    ['turned-about-x.ts', 9],
    ['turned-about-x.ts', -9],
    ['line-mirror.ts', 7],
    ['plain-box.ts', 9],
    ['turned-hole.ts', -20],
    ['solid-mirror.ts', 7],
    ['side-by-side.ts', 9],
    ['drilled.ts', 9],
    ['posts.ts', 5],
    ['posts.ts', -5],
    ['common.ts', 9],
    ['drawn-hole.ts', 1],
    ['offset-out.ts', 7.9],
    ['offset-out.ts', -1.98],
    ['offset-in.ts', 1.98],
    ['offset-in.ts', -3.9],
    ['offset-clockwise.ts', 5],
    ['offset-turned-in.ts', -0.9],
    ['offset-turned-in.ts', 0.9],
    ['offset-turned-out.ts', 3],
    ['offset-circle.ts', -6.9],
    ['offset-ring.ts', -1.9],
    ['offset-ring.ts', 3.5],
    ['offset-lips.ts', 1.98],
    ['offset-flat-arc.ts', -3.5],
    ['offset-flat-arc.ts', 5],
    ['offset-slight.ts', -1.9],
    ['offset-tiny-arc.ts', -4.9],
    ['offset-slight-arc.ts', -0.1],
    ['offset-slight-arc.ts', 0.05],
  ] as const)('should still draw %s from its program as a fresh build does at x = %d', async (path, x) => {
    const artifact = await artifactOf(path);
    expect(planPreview(artifact, { '/x': x }).lane).toBe('program');
    const read = readFaceTable(await contentOf(path, { x }, false), { trusted: true });
    expect(read.ok && checkArrivedTable(artifact as TracedArtifact, { '/x': x }, read.value).outcome).toBe('agrees');
  });

  it.each([
    ['disc.ts', [9, -19]],
    ['disc-bore.ts', [9, -19]],
    ['stepped-shaft.ts', [9, -13]],
    ['disc-open.ts', [9, -19]],
  ] as const)(
    'should draw the height of %s, whose profile ends on the axis, and leave its radius',
    async (path, xs) => {
      const artifact = await artifactOf(path);
      const levels = Object.fromEntries(artifact.slots.map(({ name, level }) => [name, level]));
      expect(levels).toEqual({ x: 'exact', y: 'structural' });
      const rates = massRates(artifact as TracedArtifact).parameters;
      expect(Object.fromEntries(rates.map(({ pointer, kind }) => [pointer, kind]))).toEqual({
        '/x': 'smooth',
        '/y': 'none',
      });
      for (const x of xs) {
        expect(planPreview(artifact, { '/x': x }).lane, String(x)).toBe('program');
        // oxlint-disable-next-line no-await-in-loop -- one kernel, one build at a time.
        const read = readFaceTable(await contentOf(path, { x }, false), { trusted: true });
        expect(
          read.ok && checkArrivedTable(artifact as TracedArtifact, { '/x': x }, read.value).outcome,
          String(x),
        ).toBe('agrees');
        // Whatever moves the end of the profile may take it off the axis, by a hair too, alone or with the height.
        for (const y of [1e-9, -1e-9, 1e-3, -1e-3, 2, -2]) {
          expect(planPreview(artifact, { '/y': y }).lane, String(y)).not.toBe('program');
          expect(planPreview(artifact, { '/x': x, '/y': y }).lane, String(y)).not.toBe('program');
        }
      }
    },
  );

  it('should call no parameter exact that a guard fails for at the base already', async () => {
    const base = { level: 'first-order', reason: 'no-guard' };
    const rim = await artifactOf('arc-rim-base.ts');
    const [x] = rim.slots;
    expect(x).toMatchObject({ ...base, detail: 'shell: arc reaches the opened face' });
    const short = await artifactOf('short-edge.ts');
    const [depth, edge] = short.slots;
    expect(depth).toMatchObject({ level: 'exact' });
    expect(edge).toMatchObject({ ...base, detail: expect.stringContaining('edge keeps its direction') as string });
  });

  it('should hold the rims of a hollow that a shell before the last one made', async () => {
    const { causes } = planPreview(await artifactOf('lean-hollow.ts'), { '/x': -0.0841 }) as { causes?: unknown };
    expect(causes).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'shell: a corner keeps its rim' })]),
    );
  });

  it.each<{ what: string; path: string; within: Record<string, number>; beyond: Record<string, number> }>([
    {
      what: 'the edges of two fillets cross on the rim',
      path: 'fillet-corner.ts',
      within: { x: 6.72 },
      beyond: { x: 6.74 },
    },
    {
      what: 'a fillet runs out on a hole',
      path: 'fillet-run-out.ts',
      within: { x: -4.6, y: -1.5 },
      beyond: { x: -4.6, y: -2.9 },
    },
  ])('should have no room where $what, and the kernel fails', async ({ path, within, beyond }) => {
    // These corners have trims with no rule, so neither is drawn: inside its guards a drag waits for other builds.
    const artifact = await artifactOf(path);
    expect(planPreview(artifact, changedOf(within)).lane).toBe('anchors');
    await expect(contentOf(path, within, false)).resolves.toBeDefined();
    expect(planPreview(artifact, changedOf(beyond))).toMatchObject({
      lane: 'kernel',
      causes: expect.arrayContaining([
        expect.objectContaining({ name: expect.stringContaining('room for a fillet') as string }),
      ]) as unknown,
    });
    await expect(contentOf(path, beyond, false)).rejects.toThrow();
  });

  it('should say that two fillets have no room at the base', async () => {
    const { slots } = await artifactOf('full-end.ts');
    const detail = expect.stringContaining('room for a fillet') as string;
    expect(slots.find(({ name }) => name === 'x')).toMatchObject({ level: 'first-order', detail });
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
