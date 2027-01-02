# @taucad/brep-lift-core

[![npm](https://img.shields.io/npm/v/@taucad/brep-lift-core)](https://www.npmjs.com/package/@taucad/brep-lift-core)
[![downloads](https://img.shields.io/npm/dm/@taucad/brep-lift-core)](https://www.npmjs.com/package/@taucad/brep-lift-core)
[![size](https://img.shields.io/npm/unpacked-size/@taucad/brep-lift-core)](https://www.npmjs.com/package/@taucad/brep-lift-core)
[![license](https://img.shields.io/npm/l/@taucad/brep-lift-core)](./LICENSE)
[![provenance](https://img.shields.io/badge/provenance-npm-blue)](https://docs.npmjs.com/generating-provenance-statements)

The lift: it turns a traced build and the kernel's face table at the base point into a word program over parameter
slots. Its outputs are words of that table, its guards say where the table keeps its structure, and each slot gets a
level (`exact`, `first-order` or `structural`) with a reason. It reads topology from the kernel's table and recomputes
numbers; it never predicts topology.

## Why @taucad/brep-lift-core?

- **Exact where it lifts, honest where it does not.** Every rule surface is matched against the kernel's record at the
  base; every output passes the base-point check before it is written. A table word that is no output (a face no rule
  matches, a face with a parameter map, a kept trim, an unsolved vertex) is counted in `notLifted`, and every parameter
  that reaches the build drops to `first-order`. An operation with no rule makes the rest of the stream opaque: every
  parameter on its shapes and after it is `first-order` too.
- **Right at the base is said apart.** A parameter that is not `exact` has the reason `at-base` when every surface it
  moves is written and only the edges between them, or how far the program holds, are unknown. Its rates of volume and
  mass are then right at the base (`@taucad/brep-table-core/rates`). Two surfaces that are one at the base and part with
  a parameter have no one rate, so that parameter is `equality` and the others keep their levels.
- **Complete guards by rule family.** Each family declares its guard set (profile sides, offsets, fillet tori, vertex
  roots and their isolation, trim directions, arc sweeps within one turn, loop order, finder clauses). A finder the
  rules cannot guard marks every parameter that moves its candidates or reads its selection `no-guard`; an equality
  that holds only at the base (a finder clause, an over-determined vertex, a tangency, an arc end on a box extreme)
  marks them `structural`, and so does a script guard the lift cannot compile. A guard that fails at the base already
  makes what it reads `first-order`, and leaves the other parameters alone. Angle guards hold the margin as arc
  length at their radius, and a folded `0 · x` never hides a non-finite `x` from the fallback.
- **A free-form side is written by its poles.** A Bézier side that is extruded, or turned about an axis, moves with the
  poles the script gave it, where the kernel's face has the same poles. Where it meets other faces is not known, so its
  parameters are `at-base` at best. A shell or a fillet of such a side has no rule.
- **Every vertex at its own crossing.** Two arcs cross twice, and so do a line and an arc. A vertex on a corner of a
  profile is computed from that corner, so it is right however far a drag goes. Any other root is refused when it is
  not the crossing the base has.
  Where a line meets a cylinder, a cone or a sphere, as at the seam of a circle, neither root is written as a
  difference, wherever a drag moves the circle (`specs/lean/Line.lean`).
- **What a vertex is divided by stays off zero.** Where walls come to line up, or the axes of two round walls that touch
  come to meet, only rounding is left of the divisor, and the corner would be anywhere. There the drag goes to the kernel,
  and past it the program draws again. The place of an edge that a finder reads is held the same way. So is the tip of a
  cone: every angle is the same point there, so a parameter that turns the cone and moves something else, or turns a cone
  that is mirrored as well, goes to the kernel (`specs/lean/Held.lean`).
- **What is zero at the base is asked for by a value that sees a small change.** A finder's direction is held by the sine,
  as the kernel asks; one less the cosine is half its square and sees no small turn. What is zero near the base must be
  zero far from it as well, or a small number times a square would pass; what is not quite zero there is asked for again in
  every drag.
- **A seam turns with its solid.** The kernel chooses where a cylinder that lies along no axis, or along one the other way,
  has its seam, and no rule names that place. A parameter that turns such a solid is exact only where the seam is drawn
  where the turn takes it; else it goes to the kernel. So is a turned sphere.
- **A vertex follows its own shape.** Where its faces leave a vertex free, the extrusion or revolution that made one of
  them places it: by a point of its outline, or else by the diameter of its circle. Whatever else goes through the vertex
  at the base is then ignored. With neither, the planes that go through it at the base place it by chance, whichever
  solid or part they are of, and each parameter that moves one is `equality`. `specs/lean/VertexOwner.lean` proves this
  rule, and `specs/lean/Room.lean` the guards that keep room for blends and hollows.
- **An outline does not cross itself.** Every outline drawn by hand is looked at, also under a shell and in a solid of
  revolution. One that crosses or touches itself at the base has no `exact` parameters, and one side coming to another
  in a drag sends the drag to the kernel. Sides are kept apart by one direction each pair, chosen at the base, so an
  outline with no such direction, or a drag that needs another one, goes to the kernel too. Of two
  or three sides each pair shares a corner, so nothing touches where such an outline turns over, and one long step may take
  any other past every guard: each outline keeps the sign of its area. The hollow of a shell has no such guard, for its
  sides need not meet.
- **An outline may be cut out of others.** The outlines that a 2D fuse or cut joined are guarded side by side, as the
  extrusions of a boolean are: a hole that comes to a side, to another hole or out of a larger one sends the drag to the
  kernel. No guard describes a tool that has a hole of its own, nor
  such outlines in a shell or about an axis.
- **A turned face keeps its outside and its kind.** The cone of a sloped line stops where the line comes level, for its
  outside points the other way after and the kernel takes one that rises by less than 1e-7 of its length for another kind
  of surface, and where it comes upright: the kernel takes a line that leans by less than 0.0005
  for another kind of surface. A drag may pass from one side of upright to the other. The torus of an arc stops where it
  is no ring any more: there the kernel makes another kind of surface of it. A fillet's torus may pass that point,
  unless a shell offsets it.
- **An arc keeps a sweep.** The kernel fails, or loses the hollow of a shell, where an edge of an arc sweeps less than
  about 0.0014 radians, and leaves the outline open where the point that gives an arc comes to its end. The guards stop
  at 0.002 radians and well before that point, and where a radius is over 150 times the narrower side of its face:
  the 32-bit angles of the table would leave the loop open there.
- **A drag draws nothing the table cannot hold.** The table's writer leaves out a trim under a ten-thousandth of its
  face's box both ways (0.08 mm on a face of 800), and a cone may have its point of reference past its tip, with a radius
  under zero. A face far from the origin of its frame has few steps of a 32-bit number across it: under 0.0015 of that
  distance the table's reader may refuse it. The guards stop before all three.
- **A base that is not closed drives no drag.** Where two fillets of one wall have no room the kernel hands over a solid
  with edges on one face alone. A new build may mend it, so no parameter of such a part is `exact`. On a turned solid
  the solid may be closed and still another one, so the blends at both ends of each wall and ring must leave some of it.
- **A shell or a fillet that may do something else is not drawn.** The kernel leaves out what it takes for a smooth
  join: a corner that turns by less than 0.1 radians where a face beside it is no plane, or by less than 0.002 between
  planes, and a corner of a shell whose sine times the wall is under 0.01 mm. The guards stop before each, and before a
  corner turns the other way. A corner on the opened face is square by construction, or off square by more than the
  0.001 mm within which the kernel joins two ends, and no wall is thinner than that. A shell that did nothing at the
  base, whose finder opened no face or which made no offset for one of its walls, has no `exact` parameter among all
  those of the solid it hollows. Neither has one whose walls leave its hollow no room at the base: such a hollow has a side
  that runs backwards, or an arc or a depth under zero. A face says what a shell made for its own solid alone, and in a
  group each member is one: the faces that hang together are of a member with a surface on every one of them. Of two
  shells each answers for its own offsets, and the second guards the rims of the first one's hollow as it does those of
  the solid.
- **The hollow of a shell does not cross itself.** It is an outline too, with every wall but an opened one moved in by the
  thickness, and its sides stay apart as those of any outline do. Its arcs keep a sweep, and a side beside a corner of
  less than about 11 degrees keeps a length: the kernel joins the corners of a shorter one. An arc of the hollow that
  ends on the opened face is lengthened to it by no more than a tenth of the rest of its circle, or the kernel loses it. It
  also crosses that face at more than 0.1 radians: below, the kernel's own corner is off. An arc or a
  fillet that touches the opened face crosses it, once offset, as far to either side: the kernel then takes one by
  rounding, so the crossing that is no corner must be out of the tenth it adds. Two hollows that a second shell
  makes in one wall, from its two sides, stay apart as well.
- **A torus that is cut is a ring.** The kernel cuts a torus in exact circles only while its tube is narrower than it is
  far from the axis. Past that it writes a spline that is off by up to 0.001 mm. So the offset of a fillet stays a ring
  where an opened face or a corner cuts it. Where it only touches its neighbours its borders are swept, and it may be
  wider. The offset of an arc stays a ring in either case, and so does what a torus is the offset of.
- **Booleans keep their topology or say they cannot.** A fuse or a cut is guarded pair by pair: every face of each
  extrusion or solid of revolution in one operand against every face of each in the other, faces an earlier boolean hid
  included. Two faces may lie on one surface by an identity of the program, cross at a right angle, keep their order as
  parallel planes, or stay apart by one direction or inside a cylinder. A wall may also cross a plane at an angle, or a
  whole circle, while each end of its side stays on its side of that and no third face comes to where they meet. An end
  that touches a plane at the base alone may grow into the other operand, where nothing shows it. Any other pair (two
  cylinders that cross, a face about an axis that something cuts through, a sphere, a mirrored solid) leaves every
  parameter of both operands `at-base` at best. The guards are conservative: they may send a drag that keeps the topology to the kernel, and
  `src/rules/booleans.ts` says why they pass none that changes it.
- **What the kernel does after a boolean is guarded too.** It makes one face of two that come to one plane or one circle,
  joins a cut circle across its seam only where the gap is wide enough, takes what ends within 0.001 mm of the seam of a
  hollow for an end of the seam, and may lose a ring that is in two halves: a
  solid with a whole ring has no `exact` parameters in a boolean.
- **A shell or a fillet may take part in a boolean** where the shell opens one end of an extrusion and nothing else, and
  the fillet is on the edges in the plane of an end. What comes near one stays 0.003 mm farther off, for the kernel's
  vertices are less exact there, and out of the space of the blends, those of a hole too. Where the shell grows
  round a corner the hollow has an arc about it. Each boolean is guarded with that arc as a wall, also when nothing of it
  is left, and once more with the sharp corner, which reaches farther into the wall.
- **Guards grow with the faces.** A separation that other guards imply has none of its own (a row of holes is kept apart
  by neighbours), and past a fixed count of face pairs both operands are `program-too-large`.
- **A finder on extrusions finds the same edges.** Each clause of a finder of edges is decided for every wall and every
  end of the extrusions, along one axis, that a solid or a boolean is made of, and each keeps its side of what the
  clause names. A fillet there also keeps room for its blends. A box that takes part of a wall, a plane across a circle,
  `ofLength`, a direction that turns, a sharp corner or extrusions along two axes leave the fillet to the kernel, and so
  does the point where the blends of two level edges meet at a sharp outer corner.
- **A callback that picks edges by their middles is held too.** Where the script tests the middle of each edge (Replicad's
  `edge.pointAt(0.5)`), the middle of a circle is written with the circle's own centre, radius and height, and every
  test of every edge it was asked about keeps its outcome. A middle that may be of two edges, a solid with a side that is no
  whole circle, or a test that reads the middle of another edge too leaves the fillet to the kernel.
- **What rounding may move is named.** The lift says which registers are numbers of the script, angles brought to their
  branch and points of an iterated solve (`LiftedArtifact.names`). `planPreview` bounds the rounding of each step by them
  and sends one that may be off to the kernel; a name that the lift forgets refuses a step and never draws one.
- **An identity stays one.** A zero that holds through `max`, `abs`, a root or another function of several pieces is
  guarded too, for it may hold on one piece only.
- **Kernel-neutral.** No kernel import: a kernel plugin maps its operation names to the rule vocabulary
  (`liftRuleNames` of `/rules`) and hands over its trace, its table and its shadows.

## Install

```bash
npm i @taucad/brep-lift-core
```

## Quick start

```typescript
import { lift } from '@taucad/brep-lift-core';
import { liftInterpreter } from '@taucad/brep-lift-core/rules';
import { compareLiftedWords } from '@taucad/brep-lift-core/check';

// `table` and `shadows` come from the kernel's face table at the base; `operations`, `slots` and `guards` from the
// traced build; `rules` is the kernel plugin's operation-to-rule map.
const { artifact, demoted } = lift({
  table,
  shadows,
  slots,
  operations,
  guards,
  rules,
  interpreter: liftInterpreter,
});

// In continuous integration only: compare every output with a kernel build at a point that moves every slot.
const check = compareLiftedWords(artifact, movedSlots, movedShadows);
```

A host checks the program it previewed with against each table that arrives, and keeps what failed in a mask:

```typescript
import { addDemotions, applyDemotions, checkArrivedTable } from '@taucad/brep-lift-core/check';
import { planPreview } from '@taucad/scalar-core';

// `mask` starts as `{}` for each source; `changed` holds the parameters that differ from `previous`'s base.
mask = addDemotions(mask, checkArrivedTable(previous, changed, arrived.table));
const plan = planPreview(applyDemotions(arrived, mask), { '/width': 46 });
```

## API

| Export                                                   | Purpose                                                                               |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `lift(input)`                                            | The artifact without its table, the demoted slots and statistics                      |
| `liftSteps(input)`                                       | The same lift in small steps, for a thread that must stay responsive                  |
| `/rules`: `liftInterpreter`                              | The rule families, for `LiftInput.interpreter`                                        |
| `/rules`: `liftRuleNames`, `liftRuleFamilies`            | The rule vocabulary and the guard set each family declares                            |
| `/check`: `compareLiftedWords(artifact, slots, shadows)` | Every output against kernel words, with the guards that fail there                    |
| `/check`: `checkAllParametersMoved(...)`                 | The all-parameters-moved check; returns the pointers to demote (`check-failed`)       |
| `/check`: `checkArrivedTable(artifact, changed, table)`  | The faces a program predicted against a new table's, as a set; the pointers to demote |
| `/check`: `addDemotions`, `applyDemotions`               | A host's demotion mask: add a check's result, apply it before `planPreview`           |
| `/check`: `demoteSlots(slots, pointers, reason?)`        | Slots demoted to `first-order` for the life of a structure                            |
| `/check`: `liftWordTolerance`, `liftAngleTolerance`      | The comparison's pass lines: 1e-4 mm for lengths, 1e-6 rad for angle outputs          |

A large model takes a while to lift. `liftSteps` is a generator that returns what `lift` returns and yields after each
small piece, so a worker can read its messages in between and drop the lift when a newer edit aborts it:

```typescript
import { liftSteps } from '@taucad/brep-lift-core';

const steps = liftSteps(input);
let step = steps.next();
while (!step.done) {
  await yieldToMessages(); // the host's own, once a time slice is used up
  signal.throwIfAborted();
  step = steps.next();
}
const { artifact } = step.value;
```

The `/check` subpath holds the continuous-integration checks and the host's check of an arriving table; a host that
only lifts imports the root and `/rules`. The rule families have their own entry, so a host can load them with its first
trace. On `six-axis-arm`'s native table the vertex test compiles 84 line-against-quadric vertices: the table leaves out the one
part the face-table writer refuses, and the 87-vertex count waits for the writer to test a Bézier trim's curve rather
than its control polygon (V15).

## Environment

| Host           | Supported | Notes                            |
| -------------- | --------- | -------------------------------- |
| Browser worker | Yes       | no Node built-ins in the payload |
| Node.js        | Yes       | `>=24`                           |

## Versioning and stability

Pre-1.0: a minor version may break. Pin `~0.1.0` rather than `^0.1.0`.
See [version-policy.md](https://github.com/taucad/tau/blob/main/docs/policy/version-policy.md).

## Security and provenance

Every release is published from GitHub Actions with npm trusted publishing and
[provenance](https://docs.npmjs.com/generating-provenance-statements). Verify a downloaded tree:

```bash
npm audit signatures
```

## License

Apache-2.0 — see [LICENSE](./LICENSE).

## Links

- [Documentation](https://tau.new/docs/runtime)
- [Source](https://github.com/taucad/tau/tree/main/packages/core/brep-lift)
- [Changelog](https://github.com/taucad/tau/blob/main/packages/core/brep-lift/CHANGELOG.md)
- [Issues](https://github.com/taucad/tau/issues)
