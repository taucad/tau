// @vitest-environment node
/**
 * What the Replicad library answers a script decides a branch as a number does, though the seam reports only numbers
 * (charter D27). Every model below draws another part when `w` moves, by an answer that holds no number: no
 * parameter behind the answer may stay live, and the others keep their levels.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { buildWithTier, createProjectVm, freshTier, initReplicad, traceLastBuild } from '#tracer/trace.test-utils.js';
import type { ReplicadTrace } from '#tracer/trace.js';

vi.setConfig({ testTimeout: 120_000 });

beforeAll(async () => {
  await initReplicad();
}, 120_000);

const traceOf = async (body: string, moduleScope = ''): Promise<ReplicadTrace> => {
  const source = `
import * as replicad from 'replicad';
import { drawRectangle, drawRoundedRectangle, fuse2D, getOC, isPoint, makeBaseBox, Plane, Solid, Vector } from 'replicad';
export const defaultParams = { w: 25, x: 9 };
${moduleScope}
export default (p) => {
  const plate = drawRectangle(p.w, 5), far = drawRectangle(4, 2).translate(16.5, 0);
  const common = plate.intersect(far);
  let on, off, more = [];
  ${body}
  return [makeBaseBox(4, on ? 12 : 5, 3), makeBaseBox(4, 4, 4).translateX(p.x), ...more];
};`;
  const vm = await createProjectVm({ 'project/main.ts': source });
  const tier = freshTier();
  const trace = await traceLastBuild(vm, tier, await buildWithTier(vm, tier, { entry: 'project/main.ts' }));
  expect([trace.outcome, trace.detail]).toEqual(['answered', undefined]);
  return trace;
};
const slotOf = (trace: ReplicadTrace, pointer: string) => {
  const { level, reason } = trace.slots.find((slot) => slot.pointer === pointer)!;
  return `${level} ${reason}`;
};

/** Parameters that a limit of the stream holds at `level` or below. */
const limitedTo = (trace: ReplicadTrace, level: string): string[] => [
  ...new Set(trace.stream!.limits.filter((limit) => limit.level === level).map(({ pointer }) => pointer)),
];

describe('answers of the library that hold no number', () => {
  it.each([
    ['a boolean of a box', 'on = !plate.boundingBox.isOut(far.boundingBox);'],
    ['a boolean of a profile', 'on = plate.blueprint.isInside([14, 0]);'],
    ['a boolean of a vector', 'on = new Vector([p.w, 0, 0]).equals(new Vector([30, 0, 0]));'],
    ['a boolean of a function', 'on = isPoint(common.innerShape);'],
    ['text', "on = plate.serialize().includes('15');"],
    ['text of a getter', "on = plate.repr.includes('30');"],
    ['a member that may be null', 'on = common.innerShape;'],
    ['a member by a computed name', "on = common['inner' + 'Shape'];"],
    ['a member in an optional chain', 'on = common?.innerShape?.curves;'],
    ['null against an object', 'on = fuse2D(null, common.innerShape) ?? false;'],
    ['a list', 'on = plate.blueprint.curves.length > 4;'],
    ['a number the seam does not report', 'on = replicad.draw([0, 0]).lineTo([p.w, 0]).pointer[0] > 28;'],
    [
      'a method called by a built-in',
      'on = Reflect.apply(plate.boundingBox.isOut, plate.boundingBox, [far.boundingBox]);',
    ],
    ['a function given to a built-in', 'on = [common.innerShape].map(isPoint)[0];'],
    [
      'the class of an object',
      'on = makeBaseBox(p.w, 5, 4).cut(makeBaseBox(4, 9, 9).translateX(14)) instanceof Solid;',
    ],
    ['the constructor of an object', 'on = makeBaseBox(p.w, 5, 4).constructor === Solid;'],
    ['a failure', "try { makeBaseBox(p.w / 5, 20, 9).fillet(3, (e) => e.inDirection('Z')); } catch { on = true; }"],
    [
      'an object changed in place',
      'const b = far.boundingBox; b.add(plate.boundingBox); on = b.containsPoint([14, 0]);',
    ],
    [
      'an object a callback returned',
      `const rail = drawRectangle(20, 20).sketchOnPlane();
      const swept = rail.sweepSketch((plane) => replicad.sketchCircle(p.w / 25, { plane }));
      on = swept.boundingBox.isOut(makeBaseBox(2, 2, 2).translate(11.5, 0, 0).boundingBox);`,
    ],
    [
      'an object written to another',
      'const at = new Plane([0, 0, 0]); at.origin = new Vector([p.w, 0, 0]); on = at.origin.equals(new Vector([30, 0, 0]));',
    ],
    [
      'an object changed through the one that holds it',
      'const at = new Plane([1, 0, 0]); at.origin.rotate(p.w); on = at.translateX(0).origin.equals(new Vector([1, 0, 0]));',
    ],
    [
      'a list changed after it was given',
      'const at = [p.w, 0, 0]; const v = new Vector(at); at[0] = 1; on = v.equals(new Vector([30, 0, 0]));',
    ],
  ])('%s takes only the parameters behind it', async (_, body) => {
    const trace = await traceOf(body);
    expect(slotOf(trace, '/w')).toBe('structural escape');
    expect(slotOf(trace, '/x')).toBe('pose transform-only');
  });

  it.each([
    ['the OpenCascade module', 'on = getOC();'],
    ['a raw shape', 'on = makeBaseBox(p.w, 5, 4).wrapped;'],
    ['an object taken apart', 'const { innerShape } = common; on = innerShape;'],
    ['an object taken apart as an argument', 'on = (({ innerShape }) => innerShape)(common);'],
    ['a copy of an object', 'on = { ...common }.innerShape;'],
    ['the members of an object', 'for (const key in common) on ||= common[key] === null;'],
    ['the values of an object', 'on = Object.values(common).some(Boolean);'],
    ['a name in an object', "on = 'curves' in common;"],
    ['a list held by an object', 'new Plane([0, 0, 0]).origin = [p.w, 0, 0];'],
    // A pattern reads `boundingBox` and `blueprint` with nobody watching, so where the object came from is unknown.
    ['a box a parameter pattern takes', 'on = (({ boundingBox }) => boundingBox.isOut(far.boundingBox))(plate);'],
    [
      'a box the pattern of a callback takes',
      'on = [plate].map(({ boundingBox }) => boundingBox).every((box) => box.isOut(far.boundingBox));',
    ],
    [
      'a box a nested pattern takes',
      'const { it: { boundingBox } } = { it: plate }; on = boundingBox.isOut(far.boundingBox);',
    ],
    [
      'a box the pattern of a loop takes',
      'for (const { boundingBox } of [plate]) on = boundingBox.isOut(far.boundingBox);',
    ],
    ['a profile a pattern takes', 'on = (({ blueprint }) => blueprint.isInside([14, 0]))(plate);'],
    ['a flat box a pattern takes', 'on = (({ boundingBox }) => boundingBox.containsPoint([14, 0]))(plate);'],
    [
      'a vector a pattern takes, by a method that returns it',
      'on = (({ origin }) => origin.rotate(0))(new Plane([p.w, 0, 0])).equals(new Vector([30, 0, 0]));',
    ],
    [
      'a box a pattern takes, given to another',
      'on = far.boundingBox.isOut((({ boundingBox }) => boundingBox)(plate));',
    ],
  ])('%s takes every parameter', async (_, body) => {
    const trace = await traceOf(body);
    expect(slotOf(trace, '/w')).toMatch(/^structural/u);
    expect(slotOf(trace, '/x')).toBe('structural escape');
  });

  it.each([
    ['the OpenCascade module', 'getOC()'],
    ['a constant with a raw object', 'new Vector([1, 0, 0]).wrapped'],
  ])('%s taken at module scope takes every parameter', async (_, taken) => {
    const trace = await traceOf('on = held;', `const held = ${taken};`);
    expect(slotOf(trace, '/w')).toMatch(/^structural/u);
    expect(slotOf(trace, '/x')).toBe('structural escape');
  });

  it('keeps the arguments an operation had when the script changes its list', async () => {
    const trace = await traceOf('const at = [p.x, 0, 0]; far.sketchOnPlane().extrude(1).translate(at); at[0] = 9;');
    expect(limitedTo(trace, 'first-order')).toContain('/x');
  });

  it.each([
    ['an operation', 'try { drawRoundedRectangle(p.w, 20, 4); on = true; } catch {}'],
    [
      'a chain of operations',
      "try { makeBaseBox(p.w, 20, 9).fillet(3, (e) => e.inDirection('Z')); on = true; } catch {}",
    ],
    ['a call that is no operation', 'try { new Vector([p.w, 0, 0]).normalized(); on = true; } catch {}'],
    ['a getter', 'try { plate.cut(far).blueprint; on = true; } catch {}'],
  ])('%s that succeeds unused keeps no parameter above first-order', async (_, body) => {
    const trace = await traceOf(body);
    expect(limitedTo(trace, 'first-order')).toEqual(['/w']);
    expect(slotOf(trace, '/x')).toBe('pose transform-only');
  });

  const block = 'const block = makeBaseBox(p.w, 9, 6), box = makeBaseBox(2, 2, 9).translateX(14).boundingBox;';
  const isIn = '!box.isOut(element.boundingBox)';
  const rounded = (clause: string): string => `${block} block.fillet(1, (e) => e.when(({ element }) => ${clause}));`;
  const upright = "element.geomType === 'LINE'";
  it.each([
    ['a name', rounded(`{ on = ${isIn}; return ${upright}; }`)],
    ['a name an increment writes', `let n = 0; ${rounded(`{ if (${isIn}) n++; return ${upright}; }`)} on = n > 0;`],
    ['a name a logical assignment writes', rounded(`{ on ||= ${isIn}; return ${upright}; }`)],
    ['a name a pattern writes', rounded(`{ [on] = [${isIn}]; return ${upright}; }`)],
    ['a name a loop writes', rounded(`{ for (on of [${isIn}]); return ${upright}; }`)],
    [
      'a name of a function it calls',
      rounded(`{ const keep = (v) => { on = v; }; keep(${isIn}); return ${upright}; }`),
    ],
    ['a list', `const kept = []; ${rounded(`{ kept.push(${isIn}); return ${upright}; }`)} on = kept.includes(true);`],
    [
      'a list, through a built-in',
      `const kept = []; ${rounded(`{ Reflect.apply(kept.push, kept, [${isIn}]); return ${upright}; }`)} on = kept.includes(true);`,
    ],
    ['a member', `const kept = {}; ${rounded(`{ if (${isIn}) kept.is = true; return ${upright}; }`)} on = kept.is;`],
    [
      'a deleted member',
      `const kept = { not: 1 }; ${rounded(`{ if (${isIn}) delete kept.not; return ${upright}; }`)} on = !kept.not;`,
    ],
    [
      'a map',
      `const kept = new Map(); ${rounded(`{ kept.set('is', ${isIn}); return ${upright}; }`)} on = kept.get('is');`,
    ],
    [
      'a private member',
      `class Kept { #is; ask(v) { this.#is = v; } get is() { return this.#is; } } const kept = new Kept(); ${rounded(`{ kept.ask(${isIn} || kept.is); return ${upright}; }`)} on = kept.is;`,
    ],
    [
      'an iterator',
      `const kept = [1, 2].values(); ${rounded(`{ if (${isIn}) for (const _ of kept) break; return ${upright}; }`)} on = kept.next().done;`,
    ],
    [
      'a generator',
      `const kept = (function* () { yield 1; })(); ${rounded(`{ if (${isIn}) [...kept]; return ${upright}; }`)} on = kept.next().done;`,
    ],
    [
      'an object of the library',
      `const kept = new Vector([1, 0, 0]); ${rounded(`{ if (${isIn}) kept.rotate(90); return ${upright}; }`)} on = kept.equals(new Vector([0, 1, 0]));`,
    ],
    [
      'a failure',
      `${block} try { block.fillet(1, (e) => e.when(({ element }) => { if (${isIn}) throw new Error(); return ${upright}; })); } catch { on = true; }`,
    ],
    [
      'a name a function given by name writes',
      `const pick = ({ element }) => { if (${isIn}) on = true; return ${upright}; }; ${block} block.fillet(1, (e) => e.when(pick));`,
    ],
    [
      'a function it was given',
      `const ask = (take) => { ${rounded(`(take(${isIn}), ${upright})`)} }; ask((v) => { on = v; });`,
    ],
    [
      'another finder',
      `const kept = new replicad.EdgeFinder(); ${rounded(`{ if (${isIn}) kept.inDirection('Z'); return ${upright}; }`)} on = kept.filters.length > 0;`,
    ],
    [
      'a getter',
      `const kept = { is: false, get note() { this.is = true; return 1; } }; ${rounded(`!(${isIn} && kept.note) && ${upright}`)} on = kept.is;`,
    ],
    ['the count of its calls', `let n = 0; ${rounded(`{ n += 1; return ${upright}; }`)} on = n > 12;`],
  ])('should take the parameters behind what a callback asks and keeps in %s', async (_, body) => {
    const trace = await traceOf(body);
    expect(slotOf(trace, '/w')).toBe('structural escape');
    expect(slotOf(trace, '/x')).toBe('pose transform-only');
  });

  it.each([
    ['chooses with an answer', rounded(`!${isIn} && ${upright}`)],
    [
      'keeps it in names of its own',
      rounded(`{ let is; is = ${isIn}; for (let i = 0; i < 2; i++) is ||= false; return !is && ${upright}; }`),
    ],
    [
      'hands it to a function of the script',
      `const both = (...v) => v.every(Boolean); ${rounded(`both(!${isIn}, ${upright})`)}`,
    ],
    [
      'hands it to a function it is given by name',
      `const pick = ({ element }) => !${isIn} && ${upright}; ${block} block.fillet(1, (e) => e.when(pick));`,
    ],
  ])('should leave a parameter first-order when a callback only %s', async (_, body) => {
    const trace = await traceOf(body);
    expect(slotOf(trace, '/w')).not.toMatch(/escape/u);
    expect(limitedTo(trace, 'first-order')).toContain('/w');
  });

  it('keeps a number a callback returns out of the pose', async () => {
    const trace = await traceOf('replicad.makeBox([0, 0, 0], [9, 9, 9]).fillet(() => p.x / 9);');
    expect(slotOf(trace, '/x')).not.toMatch(/^pose/u);
    expect(limitedTo(trace, 'first-order')).toContain('/x');
  });

  it('settles answers that are the same whatever the parameters are', async () => {
    const trace = await traceOf('const s = plate.clone().sketchOnPlane(); s.delete(); common.boundingBox.center;');
    expect(slotOf(trace, '/w')).not.toMatch(/escape/u);
    expect(slotOf(trace, '/x')).toBe('pose transform-only');
  });

  describe('the middle of an edge', () => {
    // A boolean leaves each circle one edge.
    const disc = `const round = (r) => replicad.drawCircle(r).sketchOnPlane().extrude(5), disc = round(p.w).cut(round(3));`;
    const asks = (clause: string): string =>
      `${disc} more = [disc.fillet(1, (e) => e.when(({ element }) => ${clause}))];`;

    it('should leave the tests of it to the lift', async () => {
      const { stream, slots } = await traceOf(asks('element.pointAt(0.5).x > p.w - 1'));
      const fillet = stream!.operations.find(({ op }) => op === 'EdgeFinder.when');
      expect(fillet?.args.length).toBeGreaterThan(1);
      expect([...stream!.held]).toEqual(['/w']);
      expect(stream!.guards).toEqual([]);
      expect(slots.find(({ pointer }) => pointer === '/w')?.reason).not.toBe('geometry-read');
    });

    it.each([
      ['asks for another point', asks('element.pointAt(0.25).y > 1 - p.w')],
      [
        'tests something else of the edge too',
        asks("element.pointAt(0.5).x > p.w - 1 && element.geomType === 'CIRCLE'"),
      ],
      ['tests nothing of some edges', asks('p.x > 100 || (element.pointAt(0.5), true)')],
      ['keeps the middle', asks('{ const at = element.pointAt(0.5); on = at.x > 27; return at.x > p.w - 1; }')],
      [
        'takes the middle of another edge',
        `${disc} const [first] = disc.edges; more = [disc.fillet(1, (e) => e.when(() => first.pointAt(0.5).z > p.w - 99))];`,
      ],
      [
        'is one of two',
        `${disc} more = [disc.fillet(1, (e) => e.when(({ element }) => element.pointAt(0.5).x > p.w - 1).when(({ element }) => element.pointAt(0.5).z > 1))];`,
      ],
    ])('should leave nothing to the lift when a callback %s', async (_, body) => {
      const trace = await traceOf(body);
      expect([...trace.stream!.held]).toEqual([]);
      expect(trace.stream!.operations.map(({ args }) => args[0])).toContain('no rule for this selection');
    });
  });
});
