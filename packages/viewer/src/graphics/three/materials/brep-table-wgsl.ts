/**
 * The BRep table presenter's static WGSL (BRep WGSL blueprint, "Presenter programs", analytic proxy; work package W40).
 * Tau-authored text, the same for every table: the model is data these functions read from the word block (policy
 * `webgpu-shader-and-pipeline-policy.md` rule 10). They compute no parameter arithmetic and every loop is bounded by a
 * table size the reader validated (`faceTableLimits`) or a constant here.
 *
 * Rewritten from the spikes' text (S3 `B2.wgsl`, S6 `s6-render.wgsl`, kept in Tau Brain lane evidence) for the frozen
 * `tau.face-table/1` layout (face-table-v1.md §§ 4 to 7) and the conventions of `@taucad/brep-table-core`'s CPU
 * reference intersector (`intersectRay`): the same parameters per kind, the same periodic wrap, the same even-odd test
 * along `+u`. Kinds 0 to 4 are drawn by the analytic proxy program; kind 7 (Bézier set) by the evaluated-grid program
 * (W41, S4's technique (b)); kinds 8 and 9 belong to W37 and never reach a draw.
 *
 * Two storage blocks are bound by name (`brep-table-presenter.node.ts`):
 *
 * - `tau_brep_words`: the table's `surface` block, uploaded unchanged; word 0 is the directory's `TWD1`.
 * - `tau_brep_host`: the host block the packer writes (`brep-table-pack.ts`): a 16-word header, then one 4-word draw a
 *   drawn face (instance, part, face, global face; analytic faces first, then Bézier sets), then 24 floats an instance
 *   (the transform and its inverse), then the transparency the host gives each instance (`f32`, 0 for its materials' own),
 *   then the trim directory (a word a global face) and the trim indices it points to (`brep-table-trims.ts`), then one 4-word grid a drawn sub-patch of a Bézier set (draw, patch, cell, split).
 *
 * Two uniform arrays are bound by name too: `tauSectionFirst` and `tauSectionSecond`, the half-spaces of the viewer's
 * section clip (`section-clip.ts`). Every program holds all of its pieces, and how many are in use is a number the caller
 * gives, so a cut that is added, moved or removed compiles nothing.
 */

import { maxSectionPieces } from '#graphics/section-cuts.js';

/**
 * Words of the host block's header. Word 0 the draw count (analytic and Bézier-set faces), 1 the instance count, 2 the
 * draws' offset, 3 the transforms', 4 the analytic draws (the first draws), 5 the grid count, 6 the grids' offset, 7 the
 * trim directory's offset (W45a), 0 for a block without trim indices, 8 the instances' transparencies' offset.
 * The grids are stored level by level, in the order of `brepGridLevels`.
 */
export const brepHostHeaderWords = 16;

/** Words of one grid in the host block: the face's draw, the patch, the cell `(i, j)` and the split `(su, sv)`. */
export const brepHostGridWords = 4;

/**
 * The most cells a side of the parameter grid one grid instance evaluates: `(n + 1)²` vertices and `2n²` triangles a
 * sub-patch. A power of two, so the geometry's fractions `k / n` and the sub-patch ends are exact in `f32` and two
 * neighbouring sub-patches evaluate their shared edge at the same parameters (no crack inside a face).
 */
export const brepGridCells = 16;

/**
 * The grid levels: cells along `u` and `v` of the grid a level's instances draw, one instanced draw each. A face's
 * patches all use one level, so their shared edges meet; a patch that needs more than {@link brepGridCells} cells along
 * a direction is split along it.
 */
export const brepGridLevels: ReadonlyArray<readonly [number, number]> = [1, 2, 4, 8, brepGridCells].flatMap((u) =>
  [1, 2, 4, 8, brepGridCells].map((v) => [u, v] as const),
);

/**
 * Words of a face's trim index before its bands: their count, then the low end of `v` and the bands a unit of it (`f32`).
 * Then a word a band and one more: where the band's groups start, from the index's first word. A group is a word (the
 * loop's ordinal in the face, the count of its curves at {@link brepTrimIndexCountShift}) and that many curve ordinals in
 * the loop, ascending.
 */
export const brepTrimIndexHeaderWords = 3;

/** Bits of a group word below its curve count: the loop's ordinal in the face (face-table-v1.md allows 4,096). */
export const brepTrimIndexCountShift = 12;

/** The highest Bézier degree a kind 7 record carries (face-table-v1.md § 6). */
export const brepBezierMaxDegree = 13;

/** Words of one draw in the host block: instance, part, face ordinal, global face index. */
export const brepHostDrawWords = 4;

/** Floats of one instance in the host block: the transform (12, face-table-v1.md § 7.1's order), then its inverse (12). */
export const brepHostTransformWords = 24;

/**
 * Segments a trim Bézier is flattened into for the even-odd test. The CPU reference uses 256; a degree 3 piece is
 * within 1e-4 of its parameter span at 32 for the trims the writer emits, under a pixel at any view.
 */
export const brepTrimBezierSegments = 32;

/**
 * Sphere-tracing steps of a torus face. A ray that runs out of steps misses that face. Only a ray grazing the tube runs
 * out (by estimate within about 0.01 mm of a 51 mm torus's silhouette), so a miss is a boundary pixel; A1 is measured
 * on interior pixels and found 0 mismatches on every torus fixture (drinking-glass, bottle).
 */
export const brepTorusSteps = 160;

/**
 * Steps out of the shell a torus hit is found in, before the search for the next one. The longest way through the shell,
 * along the ray that touches the tube, is about 40.
 */
const brepTorusShellSteps = 64;

/**
 * How far apart `f32` rounding can put a face's parameter box, a trim along its edge and the parameter of a point drawn
 * on that edge, as a share of the box's largest coordinate: 8 to 16 units in the last place. On the bench tables a box
 * and the trim along its edge are a unit apart, and SwiftShader interpolates a grid's parameter up to 6 past the edge.
 */
export const brepTrimEdgeRounding = 2 ** -20;

/**
 * How far past its parameter box a face is still drawn, as a share of the box's span, or of 1 for a shorter span. A
 * ray's hit carries the error of the whole intersection, which is far more than `brepTrimEdgeRounding`: a face that
 * ends there leaves pixels open along its joints. It is 0.011 mm on the bench's metre-long rail.
 */
export const brepTrimReach = 1e-5;

/**
 * The library: storage accessors, the face reader, trims, the analytic intersectors and the entry points the node
 * material calls. It is one `wgsl()` code node; the two blocks are its includes.
 */
export const brepTableLibrary = /* wgsl */ `
const TB_PI: f32 = 3.14159265358979;
const TB_TAU: f32 = 6.28318530717959;
const TB_INF: f32 = 3.0e38;
const TB_NONE: u32 = 0xffffffffu;
const TB_MAX_LOOPS: u32 = 4096u;
const TB_MAX_CURVES: u32 = 65536u;
const TB_BEZIER_SEGMENTS: u32 = ${brepTrimBezierSegments}u;
const TB_TORUS_STEPS: u32 = ${brepTorusSteps}u;
const TB_SHELL_STEPS: u32 = ${brepTorusShellSteps}u;
const TB_EDGE_ROUNDING: f32 = ${brepTrimEdgeRounding};
const TB_TRIM_REACH: f32 = ${brepTrimReach};
const TB_MAX_DEGREE: u32 = ${brepBezierMaxDegree}u;

fn tb_w(i: u32) -> u32 { return tau_brep_words.value[i]; }
fn tb_f(i: u32) -> f32 { return bitcast<f32>(tau_brep_words.value[i]); }
fn tb_v3(i: u32) -> vec3f { return vec3f(tb_f(i), tb_f(i + 1u), tb_f(i + 2u)); }
fn tb_h(i: u32) -> u32 { return tau_brep_host.value[i]; }
fn tb_hf(i: u32) -> f32 { return bitcast<f32>(tau_brep_host.value[i]); }
fn tb_hv3(i: u32) -> vec3f { return vec3f(tb_hf(i), tb_hf(i + 1u), tb_hf(i + 2u)); }

// ---------------------------------------------------------------------------------------------------- section clip
// What the section removes from the ray being traced: 'count' pieces, each a half-space or two, of points further than
// 'eps' past them. The ray is the world's, as the half-spaces are, and 'scale' the ray's units in one of its world units.
struct TbCut { count: u32, eps: f32, o: vec3f, d: vec3f, scale: f32 }
var<private> tb_cut: TbCut;

fn tb_beyond(a: vec4f, b: vec4f, p: vec3f, eps: f32) -> bool {
  return dot(p, a.xyz) - a.w > eps && dot(p, b.xyz) - b.w > eps;
}

// How far past its pieces a section removes a part: a face on a cut stays where the part is open, as no cap takes its
// place (sectionReachOf).
fn tb_past(closed: bool, eps: f32) -> f32 { return select(abs(eps), eps, closed); }

// Whether the section removes a point of the world.
fn tb_removed(p: vec3f, cut: vec2f) -> bool {
  let count = min(u32(cut.x), ${maxSectionPieces}u);
  for (var i = 0u; i < count; i++) {
    if (tb_beyond(tauSectionFirst.value[i], tauSectionSecond.value[i], p, cut.y)) { return true; }
  }
  return false;
}

// Whether it removes the traced ray's point at t: the ray goes on to the next surface.
fn tb_cut_away(t: f32) -> bool {
  if (tb_cut.count == 0u) { return false; }
  return tb_removed(tb_cut.o + tb_cut.d * (t / tb_cut.scale), vec2f(f32(tb_cut.count), tb_cut.eps));
}

// SwiftShader returned 0 for atan2(0, x) with x < 0 (X4): the programs carry their own.
fn tb_atan2(y: f32, x: f32) -> f32 {
  if (x == 0.0) {
    if (y > 0.0) { return 0.5 * TB_PI; }
    if (y < 0.0) { return -0.5 * TB_PI; }
    return 0.0;
  }
  let a = atan(y / x);
  if (x > 0.0) { return a; }
  if (y >= 0.0) { return a + TB_PI; }
  return a - TB_PI;
}

// The periodic parameter in [low, low + 2π), or one period down at the seam when it lands just past high (the CPU
// reference's wrap).
fn tb_wrap(value: f32, low: f32, high: f32) -> f32 {
  let r = value - low;
  var w = low + r - TB_TAU * floor(r / TB_TAU);
  if (w > high + 1.0e-5 && w - TB_TAU >= low - 1.0e-5) { w = w - TB_TAU; }
  return w;
}

// A drawn face: its draw, the part's section offsets and its record.
struct TbFace {
  instance: u32,
  part: u32,
  closed: bool,
  face: u32,
  global: u32,
  kind: u32,
  flags: u32,
  material: u32,
  surface: u32,
  firstLoop: u32,
  loopCount: u32,
  loops: u32,
  loopBoxes: u32,
  curves: u32,
  poles: u32,
  box: vec4f,
  boxMin: vec3f,
  boxMax: vec3f,
}

fn tb_face(draw: u32) -> TbFace {
  let d = tb_h(2u) + draw * ${brepHostDrawWords}u;
  var f: TbFace;
  f.instance = tb_h(d);
  f.part = tb_h(d + 1u);
  f.face = tb_h(d + 2u);
  f.global = tb_h(d + 3u);
  let p = 16u + 16u * f.part;
  f.closed = tb_w(p + 11u) != 0u;
  let record = tb_w(p + 1u) + f.face * 16u;
  f.kind = tb_w(record);
  f.surface = tb_w(p + 4u) + tb_w(record + 1u);
  f.firstLoop = tb_w(record + 2u);
  f.loopCount = min(tb_w(record + 3u), TB_MAX_LOOPS);
  f.flags = tb_w(record + 4u);
  f.material = tb_w(record + 6u);
  f.box = vec4f(tb_f(record + 7u), tb_f(record + 8u), tb_f(record + 9u), tb_f(record + 10u));
  f.loops = tb_w(p + 5u);
  f.loopBoxes = tb_w(p + 3u);
  f.curves = tb_w(p + 6u);
  f.poles = tb_w(p + 7u);
  let b = tb_w(p + 2u) + f.face * 6u;
  f.boxMin = tb_v3(b);
  f.boxMax = tb_v3(b + 3u);
  return f;
}

// The instance transform (x axis, y axis, z axis, translation) applied to a point or a direction.
fn tb_xf_point(base: u32, p: vec3f) -> vec3f {
  return tb_hv3(base) * p.x + tb_hv3(base + 3u) * p.y + tb_hv3(base + 6u) * p.z + tb_hv3(base + 9u);
}
fn tb_xf_vector(base: u32, v: vec3f) -> vec3f {
  return tb_hv3(base) * v.x + tb_hv3(base + 3u) * v.y + tb_hv3(base + 6u) * v.z;
}
fn tb_transform(instance: u32) -> u32 { return tb_h(3u) + instance * ${brepHostTransformWords}u; }

// ----------------------------------------------------------------------------------------------------------- trims
// Crossings of the ray +u from uv with the segment a-b, half-open in v as the CPU reference counts them.
fn tb_cross_segment(a: vec2f, b: vec2f, uv: vec2f) -> u32 {
  if ((a.y > uv.y) != (b.y > uv.y)) {
    let x = a.x + (uv.y - a.y) * (b.x - a.x) / (b.y - a.y);
    if (x > uv.x) { return 1u; }
  }
  return 0u;
}

// An arc's angle within a half turn of 0, where WGSL bounds what sin and cos may be off by (2⁻¹¹): a stored arc may end
// up to three half turns away.
fn tb_turn(angle: f32) -> f32 { return angle - TB_TAU * round(angle / TB_TAU); }

// An arc split at its extremes in v into pieces monotone in v; each piece counts by the segment rule on its two ends
// (half-open in v), so the ends an arc shares with its neighbours count once, as the CPU reference's polylines do. The
// arc's two ends are the loop's canonical joints (tb_inside_loops), not its own evaluation: a joint can lie past the
// circle's extreme in v, and the curve before it is counted to there, so this one is too.
fn tb_cross_arc(at: u32, uv: vec2f, start: vec2f, end: vec2f) -> u32 {
  let c = vec2f(tb_f(at + 1u), tb_f(at + 2u));
  let r = tb_f(at + 3u);
  let a0 = tb_f(at + 4u);
  let sweep = tb_f(at + 5u);
  let dv = uv.y - c.y;
  if (uv.y < min(c.y - r, min(start.y, end.y)) || uv.y > max(c.y + r, max(start.y, end.y))) { return 0u; }
  if (uv.x > c.x + r) { return 0u; }
  let dx = sqrt(max(r * r - dv * dv, 0.0));
  let d = select(-1.0, 1.0, sweep >= 0.0);
  let span = abs(sweep);
  // Arc length in angle from the start to the first extreme (an odd multiple of π/2) along the sweep, in (0, π].
  let phase = d * (0.5 * TB_PI - a0);
  var next = phase - TB_PI * floor(phase / TB_PI);
  if (next < 1e-5) { next += TB_PI; }
  var s0 = 0.0;
  var ps = start;
  var n = 0u;
  for (var piece = 0u; piece < 4u; piece++) {
    let isLast = next >= span - 1e-5;
    let s1 = select(next, span, isLast);
    let pe = select(c + r * vec2f(cos(tb_turn(a0 + d * s1)), sin(tb_turn(a0 + d * s1))), end, isLast);
    if ((ps.y > uv.y) != (pe.y > uv.y)) {
      // A piece keeps one side of the centre: the crossing is there.
      let x = c.x + select(-dx, dx, cos(tb_turn(a0 + d * 0.5 * (s0 + s1))) >= 0.0);
      if (x > uv.x) { n += 1u; }
    }
    if (isLast) { break; }
    s0 = s1;
    ps = pe;
    next += TB_PI;
  }
  return n;
}

// A rational Bézier trim of degree 1 to 3 at t, from homogeneous poles (u·w, v·w, w).
fn tb_trim_point(pole: u32, degree: u32, t: f32) -> vec2f {
  let s = 1.0 - t;
  // Bernstein weights by multiplication: pow() is undefined at 0.
  var h = vec3f(0.0);
  var binomial = 1.0;
  for (var i = 0u; i <= degree; i++) {
    var basis = binomial;
    for (var k = 0u; k < i; k++) { basis = basis * t; }
    for (var k = i; k < degree; k++) { basis = basis * s; }
    h += basis * tb_v3(pole + i * 3u);
    binomial = binomial * f32(degree - i) / f32(i + 1u);
  }
  return h.xy / h.z;
}

fn tb_cross_bezier(at: u32, header: u32, poles: u32, uv: vec2f, start: vec2f, end: vec2f) -> u32 {
  let degree = clamp((header >> 8u) & 15u, 1u, 3u);
  let first = poles + tb_w(at + 1u) * 3u;
  // The convex hull of the poles (weights are positive) and of the joints: a curve wholly above, below or left of the
  // point adds nothing. The start is the end of the curve before it, which can lie outside the poles' hull.
  var lo = min(start, end);
  var hi = max(start, end);
  for (var i = 0u; i <= degree; i++) {
    let q = tb_v3(first + i * 3u);
    let p = q.xy / q.z;
    lo = min(lo, p);
    hi = max(hi, p);
  }
  if (uv.y < lo.y || uv.y > hi.y || uv.x > hi.x) { return 0u; }
  var n = 0u;
  var a = start;
  for (var k = 1u; k <= TB_BEZIER_SEGMENTS; k++) {
    let b = select(tb_trim_point(first, degree, f32(k) / f32(TB_BEZIER_SEGMENTS)), end, k == TB_BEZIER_SEGMENTS);
    n += tb_cross_segment(a, b, uv);
    a = b;
  }
  return n;
}

// A curve's end point in the face's parameters (its start for the next curve: the loop's canonical joint).
fn tb_curve_end(at: u32, poles: u32) -> vec2f {
  let header = tb_w(at);
  let kind = header & 255u;
  if (kind == 0u) { return vec2f(tb_f(at + 3u), tb_f(at + 4u)); }
  if (kind == 1u) {
    let angle = tb_turn(tb_f(at + 4u) + tb_f(at + 5u));
    return vec2f(tb_f(at + 1u), tb_f(at + 2u)) + tb_f(at + 3u) * vec2f(cos(angle), sin(angle));
  }
  let degree = clamp((header >> 8u) & 15u, 1u, 3u);
  let q = tb_v3(poles + (tb_w(at + 1u) + degree) * 3u);
  return q.xy / q.z;
}

// Whether the parameter box of a loop (its index in the part) holds the point.
fn tb_in_loop_box(f: TbFace, li: u32, uv: vec2f) -> bool {
  let lb = f.loopBoxes + li * 4u;
  return !(uv.x < tb_f(lb) || uv.x > tb_f(lb + 1u) || uv.y < tb_f(lb + 2u) || uv.y > tb_f(lb + 3u));
}

// Crossings of the ray +u from uv with the curve at a word, from the joint before it to its own end.
fn tb_cross_curve(at: u32, poles: u32, uv: vec2f, start: vec2f, end: vec2f) -> u32 {
  let header = tb_w(at);
  let kind = header & 255u;
  if (kind == 0u) { return tb_cross_segment(start, end, uv); }
  if (kind == 1u) { return tb_cross_arc(at, uv, start, end); }
  if (kind == 2u) { return tb_cross_bezier(at, header, poles, uv, start, end); }
  return 0u;
}

// Even-odd over the face's loops. A loop whose parameter box does not hold the point adds an even count: skipped.
// Each joint is counted from one value, the previous curve's end (the last curve's for the first): two curves' own f32
// ends can miss each other by a few steps (an arc's evaluated end against a line's stored end), and a ray whose v falls
// between them would otherwise cross both or neither (PA-2, question 7).
fn tb_inside_loops(f: TbFace, uv: vec2f) -> bool {
  var crossings = 0u;
  for (var l = 0u; l < f.loopCount; l++) {
    let li = f.firstLoop + l;
    if (!tb_in_loop_box(f, li, uv)) { continue; }
    let lr = f.loops + li * 4u;
    let first = f.curves + tb_w(lr) * 8u;
    let count = min(tb_w(lr + 1u), TB_MAX_CURVES);
    if (count == 0u) { continue; }
    var start = tb_curve_end(first + (count - 1u) * 8u, f.poles);
    for (var c = 0u; c < count; c++) {
      let at = first + c * 8u;
      let end = tb_curve_end(at, f.poles);
      crossings += tb_cross_curve(at, f.poles, uv, start, end);
      start = end;
    }
  }
  return (crossings & 1u) == 1u;
}

// The same count from the curves the face's trim index (at a word of the host block) lists for the point's band of v, a
// group a loop. The band never decreases with v, which is all the host that filled it (brep-table-trims.ts) relies on.
fn tb_inside_index(f: TbFace, index: u32, uv: vec2f) -> bool {
  let top = f32(tb_h(index) - 1u);
  let band = u32(clamp(floor((uv.y - tb_hf(index + 1u)) * tb_hf(index + 2u)), 0.0, top));
  let list = index + ${brepTrimIndexHeaderWords}u + band;
  var entry = index + tb_h(list);
  let last = index + tb_h(list + 1u);
  var crossings = 0u;
  for (var g = 0u; g < TB_MAX_LOOPS && entry < last; g++) {
    let group = tb_h(entry);
    let count = group >> ${brepTrimIndexCountShift}u;
    let li = f.firstLoop + (group & ${2 ** brepTrimIndexCountShift - 1}u);
    if (tb_in_loop_box(f, li, uv)) {
      let lr = f.loops + li * 4u;
      let first = f.curves + tb_w(lr) * 8u;
      let curves = tb_w(lr + 1u);
      // Listed curves are in order, so a run of neighbours shares its joints.
      var ended = TB_NONE;
      var end = vec2f(0.0);
      for (var k = 1u; k <= count; k++) {
        let c = tb_h(entry + k);
        let before = select(c, curves, c == 0u) - 1u;
        var start = end;
        if (before != ended) { start = tb_curve_end(first + before * 8u, f.poles); }
        let at = first + c * 8u;
        end = tb_curve_end(at, f.poles);
        crossings += tb_cross_curve(at, f.poles, uv, start, end);
        ended = c;
      }
    }
    entry += count + 1u;
  }
  return (crossings & 1u) == 1u;
}

// Whether a point of the parameter box is inside the loops: by the face's trim index when it has one.
fn tb_inside(f: TbFace, uv: vec2f) -> bool {
  // The directory holds a word a global face: how far after the directory's start its index is, 0 for none.
  let directory = tb_h(7u);
  if (directory != 0u) {
    let index = tb_h(directory + f.global);
    if (index != 0u) { return tb_inside_index(f, directory + index, uv); }
  }
  return tb_inside_loops(f, uv);
}

// Set while the crossings of a ray are counted for a cap.
var<private> tb_is_counting: bool = false;

// The parameter box first (with a float slack), then the loops unless the face is untrimmed.
//
// The crossings are half-open: a point on the upper edge of the box has no trim beyond it, so it would be outside, and so
// would one that rounding puts past either edge. But the surface goes on there (a closed face's 0 is its 2π) or ends at a
// joint, whose other face does not cover the pixel either: a hole. So a point within rounding of the box's edge, or past
// the edge by no more than the reach, is judged by the nearest point where the edge's own trims can be told from it.
fn tb_trim(f: TbFace, point: vec2f) -> bool {
  let low = f.box.xz;
  let high = f.box.yw;
  // A count takes the joint of two faces from one of them: with no slack, and half-open as the crossings are.
  let slack = select(1.0, 0.0, tb_is_counting);
  let edge = slack * min(TB_EDGE_ROUNDING * max(abs(low), abs(high)), 0.25 * (high - low));
  let reach = max(slack * TB_TRIM_REACH * max(vec2f(1.0), high - low), edge);
  if (any(point < low - reach) || any(point > high + reach) || (tb_is_counting && any(point >= high))) { return false; }
  if ((f.flags & 8u) != 0u) { return true; }
  // One call: compilers inline it, and its loops are most of the program.
  return tb_inside(f, clamp(point, low + edge, high - edge));
}

// ------------------------------------------------------------------------------------------------- analytic faces
// The face's frame: origin and three orthonormal axes (face-table-v1.md § 5.7).
struct TbFrame { o: vec3f, x: vec3f, y: vec3f, z: vec3f }
fn tb_frame(f: TbFace) -> TbFrame {
  return TbFrame(tb_v3(f.surface), tb_v3(f.surface + 3u), tb_v3(f.surface + 6u), tb_v3(f.surface + 9u));
}
fn tb_local(fr: TbFrame, p: vec3f) -> vec3f { let q = p - fr.o; return vec3f(dot(q, fr.x), dot(q, fr.y), dot(q, fr.z)); }
fn tb_local_vector(fr: TbFrame, d: vec3f) -> vec3f { return vec3f(dot(d, fr.x), dot(d, fr.y), dot(d, fr.z)); }

// The face parameters of a point in the frame, as the CPU reference reads them per kind.
fn tb_uv(f: TbFace, l: vec3f) -> vec2f {
  let u = tb_wrap(tb_atan2(l.y, l.x), f.box.x, f.box.y);
  switch f.kind {
    case 0u: { return l.xy; }
    case 1u: { return vec2f(u, l.z); }
    case 2u: { return vec2f(u, l.z / cos(tb_f(f.surface + 13u))); }
    case 3u: { return vec2f(u, asin(clamp(l.z / tb_f(f.surface + 12u), -1.0, 1.0))); }
    default: {
      return vec2f(u, tb_wrap(tb_atan2(l.z, length(l.xy) - tb_f(f.surface + 12u)), f.box.z, f.box.w));
    }
  }
}

// The surface normal in the frame, unoriented (the face's reversed flag is applied by the caller).
fn tb_normal(f: TbFace, l: vec3f) -> vec3f {
  switch f.kind {
    case 0u: { return vec3f(0.0, 0.0, 1.0); }
    case 1u: { return vec3f(l.xy, 0.0); }
    case 2u: {
      let alpha = tb_f(f.surface + 13u);
      return vec3f(normalize(l.xy) * cos(alpha), -sin(alpha));
    }
    case 3u: { return l; }
    default: { return vec3f(l.xy - normalize(l.xy) * tb_f(f.surface + 12u), l.z); }
  }
}

// Roots of a·t² + 2·b·t + c, ascending; TB_INF where there is none (S3).
fn tb_quadratic(a: f32, b: f32, c: f32) -> vec2f {
  let disc = b * b - a * c;
  // A ray along a cone's generator crosses it once.
  if (a == 0.0) { return vec2f(select(-0.5 * c / b, TB_INF, b == 0.0), TB_INF); }
  if (disc < 0.0) { return vec2f(TB_INF); }
  let s = sqrt(disc);
  let q = -(b + select(-s, s, b >= 0.0));
  let r1 = q / a;
  let r2 = select(c / q, r1, q == 0.0);
  return vec2f(min(r1, r2), max(r1, r2));
}

// Where a ray from its point nearest the frame's origin meets a cylinder, a cone or a sphere.
fn tb_quadric_roots(f: TbFace, o: vec3f, d: vec3f) -> vec2f {
  let radius = tb_f(f.surface + 12u);
  switch f.kind {
    case 1u: { return tb_quadratic(dot(d.xy, d.xy), dot(o.xy, d.xy), dot(o.xy, o.xy) - radius * radius); }
    case 2u: {
      let k = tan(tb_f(f.surface + 13u));
      let r = radius + k * o.z;
      return tb_quadratic(dot(d.xy, d.xy) - k * k * d.z * d.z, dot(o.xy, d.xy) - k * d.z * r, dot(o.xy, o.xy) - r * r);
    }
    default: { return tb_quadratic(1.0, dot(o, d), dot(o, o) - radius * radius); }
  }
}

// The cone's other nappe is not the face.
fn tb_other_nappe(f: TbFace, l: vec3f) -> bool {
  let radius = tb_f(f.surface + 12u);
  return f.kind == 2u && radius + tan(tb_f(f.surface + 13u)) * l.z < -1.0e-4 * max(1.0, abs(radius));
}

// Every crossing of a ray, from its point nearest the frame's origin, with the whole torus. The distance has at most
// three turning points along it, the roots of a cubic, and at most one crossing between two of them: a sign tells
// whether there is one, so a ray that grazes the tube is counted right where the tracing below runs out of steps.
fn tb_torus_roots(f: TbFace, o: vec3f, d: vec3f) -> vec4f {
  let size = tb_f(f.surface + 12u) + tb_f(f.surface + 13u);
  let major = tb_f(f.surface + 12u) / size;
  let minor = tb_f(f.surface + 13u) / size;
  let p = o / size;
  var roots = vec4f(TB_INF);
  if (dot(p, p) >= 1.0) { return roots; }
  // A quarter of the derivative of the quartic: t³ + a·t + b.
  let a = dot(p, p) + (major - minor) * (major + minor) - 2.0 * major * major * dot(d.xy, d.xy);
  let b = -2.0 * major * major * dot(p.xy, d.xy);
  // The whole torus is within 1 of the origin.
  let turn = min(sqrt(max(0.0, -a / 3.0)), 1.01);
  var edges = array<f32, 4>(-1.01, -turn, turn, 1.01);
  var stops = array<f32, 5>(-1.01, 1.01, 1.01, 1.01, 1.01);
  var count = 1u;
  for (var i = 0u; i < 3u; i++) {
    var low = edges[i];
    var high = edges[i + 1u];
    let isDown = (low * low + a) * low + b < 0.0;
    if (isDown == ((high * high + a) * high + b < 0.0)) { continue; }
    for (var k = 0u; k < 24u; k++) {
      let middle = 0.5 * (low + high);
      if (((middle * middle + a) * middle + b < 0.0) == isDown) { low = middle; } else { high = middle; }
    }
    stops[count] = 0.5 * (low + high);
    count++;
  }
  for (var i = 0u; i < 4u; i++) {
    var low = stops[i];
    var high = stops[i + 1u];
    let isInside = tb_in_tube(p + d * low, major, minor);
    if (isInside == tb_in_tube(p + d * high, major, minor)) { continue; }
    for (var k = 0u; k < 24u; k++) {
      let middle = 0.5 * (low + high);
      if (tb_in_tube(p + d * middle, major, minor) == isInside) { low = middle; } else { high = middle; }
    }
    roots[i] = 0.5 * (low + high) * size;
  }
  return roots;
}
fn tb_in_tube(l: vec3f, major: f32, minor: f32) -> bool {
  return length(vec2f(length(l.xy) - major, l.z)) < minor;
}

// The torus: sphere tracing of its exact distance between the bounding sphere's roots; a hit outside the trims, or cut
// away, steps on through the tube. The ray's own t is 'shift' more.
fn tb_hit_torus(f: TbFace, o: vec3f, d: vec3f, tFrom: f32, shift: f32) -> f32 {
  let major = tb_f(f.surface + 12u);
  let minor = tb_f(f.surface + 13u);
  let span = tb_quadratic(1.0, dot(o, d), dot(o, o) - (major + minor) * (major + minor));
  if (span.x >= TB_INF) { return TB_INF; }
  let eps = 2.0e-5 * (major + minor);
  var t = max(span.x, tFrom);
  for (var i = 0u; i < TB_TORUS_STEPS; i++) {
    if (t > span.y + eps) { break; }
    let l = o + d * t;
    let s = length(vec2f(length(l.xy) - major, l.z)) - minor;
    if (abs(s) < eps) {
      if (!tb_cut_away(t + shift) && tb_trim(f, tb_uv(f, l))) { return t; }
      t += 16.0 * eps;
      continue;
    }
    t += abs(s);
  }
  return TB_INF;
}

// The nearest trimmed hit of one analytic face that the section keeps, for a ray in the frame with a unit direction,
// beyond tMin; TB_INF if none. Quadrics are solved from the point of closest approach to the frame origin (S6), which
// keeps the roots in f32.
fn tb_hit_local(f: TbFace, o0: vec3f, d: vec3f, tMin: f32) -> f32 {
  if (f.kind == 0u) {
    if (d.z == 0.0) { return TB_INF; }
    let t = -o0.z / d.z;
    if (t > tMin && !tb_cut_away(t) && tb_trim(f, (o0 + d * t).xy)) { return t; }
    return TB_INF;
  }
  let shift = -dot(o0, d);
  let o = o0 + d * shift;
  if (f.kind == 4u) {
    let t = tb_hit_torus(f, o, d, tMin - shift, shift);
    if (t < TB_INF && t + shift > tMin) { return t + shift; }
    return TB_INF;
  }
  let roots = tb_quadric_roots(f, o, d);
  for (var k = 0u; k < 2u; k++) {
    let t = roots[k];
    if (t >= TB_INF || t + shift <= tMin || tb_cut_away(t + shift)) { continue; }
    let l = o + d * t;
    if (tb_other_nappe(f, l)) { continue; }
    if (tb_trim(f, tb_uv(f, l))) { return t + shift; }
  }
  return TB_INF;
}

// --------------------------------------------------------------------------------- Bézier sets: evaluated grids (W41)
// S4's technique (b), promoted as rewritten text: one instance is one sub-patch of a Bézier set's patch, its
// grid evaluated in the vertex stage; the fragment stage tests the interpolated face parameter against the
// face's trims (the same tb_trim the analytic faces use). The record (face-table-v1.md § 6): degU, degV, flags,
// patchCount at words 12 to 15 of an identity frame, then per patch u0, u1, v0, v1 and the homogeneous poles
// (x·w, y·w, z·w, w), u fastest.
struct TbGrid {
  draw: u32,
  f: TbFace,
  degU: u32,
  degV: u32,
  // The patch's box in the face's parameters.
  box: vec4f,
  poles: u32,
  cell: vec2u,
  split: vec2u,
}

fn tb_grid(instance: u32) -> TbGrid {
  let at = tb_h(6u) + instance * ${brepHostGridWords}u;
  var g: TbGrid;
  g.draw = tb_h(at);
  g.f = tb_face(g.draw);
  g.degU = clamp(tb_w(g.f.surface + 12u), 1u, TB_MAX_DEGREE);
  g.degV = clamp(tb_w(g.f.surface + 13u), 1u, TB_MAX_DEGREE);
  let record = g.f.surface + 16u + tb_h(at + 1u) * (4u + 4u * (g.degU + 1u) * (g.degV + 1u));
  g.box = vec4f(tb_f(record), tb_f(record + 1u), tb_f(record + 2u), tb_f(record + 3u));
  g.poles = record + 4u;
  let cell = tb_h(at + 2u);
  let split = tb_h(at + 3u);
  g.cell = vec2u(cell & 0xffffu, cell >> 16u);
  g.split = max(vec2u(split & 0xffffu, split >> 16u), vec2u(1u));
  return g;
}

// The patch's local (s, r) in [0, 1]² of a grid fraction in [0, 1]²: integers over integers, so the end of one
// sub-patch and the start of the next are the same f32.
fn tb_grid_local(g: TbGrid, xy: vec2f) -> vec2f {
  return (vec2f(g.cell) + xy) / vec2f(g.split);
}

// Bernstein polynomials of degree n at t, by the triangle recursion (exactly 0 and 1 at the ends; pow() is not used).
fn tb_bernstein(n: u32, t: f32) -> array<f32, ${brepBezierMaxDegree + 1}> {
  var b: array<f32, ${brepBezierMaxDegree + 1}>;
  b[0] = 1.0;
  let s = 1.0 - t;
  for (var k = 1u; k <= n; k++) {
    for (var i = k; i >= 1u; i--) { b[i] = s * b[i] + t * b[i - 1u]; }
    b[0] = s * b[0];
  }
  return b;
}

// Derivatives of the Bernstein polynomials of degree n at t: n (B[n-1, i-1] - B[n-1, i]).
fn tb_bernstein_derivative(n: u32, t: f32) -> array<f32, ${brepBezierMaxDegree + 1}> {
  let lower = tb_bernstein(n - 1u, t);
  var d: array<f32, ${brepBezierMaxDegree + 1}>;
  for (var i = 0u; i <= n; i++) {
    var a = 0.0;
    var b = 0.0;
    if (i >= 1u) { a = lower[i - 1u]; }
    if (i < n) { b = lower[i]; }
    d[i] = f32(n) * (a - b);
  }
  return d;
}

// A patch's point and unoriented unit normal in part space at local (s, r), from one evaluation with the rational
// partial derivatives. The normal is 0 where the cross product is no larger than the f32 rounding of the derivatives
// can make it: at an edge collapsed to a point away from the origin, the poles cancel to noise, not to 0, and the noise
// has a direction. A derivative of degree n sums terms of size n |p| w, so its rounding is some units of 6e-8 n |p| w.
// 'n' is zero where the cross product is no larger than its rounding; 'rough' is its direction all the same.
struct TbPatchPoint { p: vec3f, n: vec3f, rough: vec3f }
fn tb_patch_frame(g: TbGrid, sr: vec2f) -> TbPatchPoint {
  let bu = tb_bernstein(g.degU, sr.x);
  let bv = tb_bernstein(g.degV, sr.y);
  let du = tb_bernstein_derivative(g.degU, sr.x);
  let dv = tb_bernstein_derivative(g.degV, sr.y);
  var h = vec4f(0.0);
  var hu = vec4f(0.0);
  var hv = vec4f(0.0);
  for (var j = 0u; j <= g.degV; j++) {
    var row = vec4f(0.0);
    var rowU = vec4f(0.0);
    for (var i = 0u; i <= g.degU; i++) {
      let at = g.poles + (i + j * (g.degU + 1u)) * 4u;
      let q = vec4f(tb_v3(at), tb_f(at + 3u));
      row += bu[i] * q;
      rowU += du[i] * q;
    }
    h += bv[j] * row;
    hu += bv[j] * rowU;
    hv += dv[j] * row;
  }
  let p = h.xyz / h.w;
  let alongU = hu.xyz - p * hu.w;
  let alongV = hv.xyz - p * hv.w;
  let n = cross(alongU, alongV);
  let size = length(n);
  let rounding = 2.0e-6 * length(h.xyz);
  let noise = rounding * (f32(g.degU) * length(alongV) + f32(g.degV) * length(alongU));
  if (!(size > 1.0e-30)) { return TbPatchPoint(p, vec3f(0.0), vec3f(0.0)); }
  let unit = n / size;
  return TbPatchPoint(p, select(vec3f(0.0), unit, size > noise), unit);
}

// The point and normal, the normal stepped a little toward the patch's centre where the derivatives vanish (an edge
// collapsed to an apex); the point is always the one at (s, r), so neighbouring grids meet.
fn tb_patch_point_normal(g: TbGrid, sr: vec2f) -> TbPatchPoint {
  var e = tb_patch_frame(g, sr);
  if (all(e.n == vec3f(0.0))) { e.n = tb_patch_frame(g, mix(sr, vec2f(0.5), 1.0e-3)).n; }
  if (all(e.n == vec3f(0.0))) { e.n = tb_patch_frame(g, mix(sr, vec2f(0.5), 1.0e-1)).n; }
  // A patch so small that every cross product is under the line keeps its own, rounding and all, not a zero normal.
  if (all(e.n == vec3f(0.0))) { e.n = e.rough; }
  return e;
}

// A grid vertex from one patch evaluation: its point in table space (column 0), its unit normal in table space
// (column 1, unoriented; the presenter turns it toward the eye) and its face parameter (u, v) (column 2, .xy): linear
// in the grid fraction, so the interpolated value is the parameter of the point on the chord triangle's preimage. Column
// 2's .z is the sign that turns the normal out of a closed part, and 0 for an open one, which has no outside.
fn tau_brep_grid_vertex(instance: u32, xy: vec2f) -> mat3x3f {
  let g = tb_grid(instance);
  let sr = tb_grid_local(g, xy);
  let e = tb_patch_point_normal(g, sr);
  let xf = tb_transform(g.f.instance);
  let uv = vec2f(mix(g.box.x, g.box.y, sr.x), mix(g.box.z, g.box.w, sr.y));
  let outward = select(0.0, select(1.0, -1.0, (g.f.flags & 1u) != 0u), g.f.closed);
  return mat3x3f(tb_xf_point(xf, e.p), tb_xf_vector(xf, e.n), vec3f(uv, outward));
}

// ---------------------------------------------------------------------------------------------------- entry points
// The corner of a draw's proxy box, in table space: the face box (outward-rounded by the writer, grown by a hair here
// for f32 arithmetic) through the instance transform. 'fraction' is the box geometry's corner in [0, 1]³.
fn tau_brep_corner(draw: u32, fraction: vec3f) -> vec3f {
  let f = tb_face(draw);
  let pad = 1.0e-4 * length(f.boxMax - f.boxMin) + 1.0e-3;
  let p = mix(f.boxMin - vec3f(pad), f.boxMax + vec3f(pad), fraction);
  return tb_xf_point(tb_transform(f.instance), p);
}

// A hit as the presenter reads it: (t, normal in table space, oriented toward the eye), from the point in the face's frame.
fn tb_shaded_hit(f: TbFace, xf: u32, fr: TbFrame, l: vec3f, rd: vec3f, t: f32) -> vec4f {
  let nl = tb_normal(f, l);
  var n = normalize(tb_xf_vector(xf, fr.x * nl.x + fr.y * nl.y + fr.z * nl.z));
  if ((f.flags & 1u) != 0u) { n = -n; }
  // A visible face of a closed part faces the eye; an open part's back is shaded as its front.
  if (dot(n, rd) > 0.0) { n = select(-1.0, -2.0, f.closed) * n; }
  return vec4f(t, n);
}

// The nearest trimmed hit of a draw's face for a table-space ray o + t·d (any length) with t beyond 'near' (the near
// plane, so nothing in front of it is drawn): (t, normal in table space, oriented toward the eye). t is -1 for a miss. The
// normal's length is 2 where the ray leaves a closed part, and 1 elsewhere. 'wo' and 'wd' are the same ray in the world,
// at the same t, and 'cut' what the section removes of it: how many pieces, and past them by how much.
fn tau_brep_hit(draw: u32, ro: vec3f, rd: vec3f, near: f32, wo: vec3f, wd: vec3f, cut: vec2f) -> vec4f {
  let f = tb_face(draw);
  let xf = tb_transform(f.instance);
  // Table space to part space through the inverse transform (words 12 to 23 of the instance).
  let op = tb_xf_point(xf + 12u, ro);
  let dp = tb_xf_vector(xf + 12u, rd);
  let fr = tb_frame(f);
  let o = tb_local(fr, op);
  let dl = tb_local_vector(fr, dp);
  let scale = length(dl);
  if (scale == 0.0) { return vec4f(-1.0, 0.0, 0.0, 0.0); }
  let d = dl / scale;
  tb_cut = TbCut(u32(cut.x), tb_past(f.closed, cut.y), wo, wd, scale);
  let t = tb_hit_local(f, o, d, near * scale);
  if (t >= TB_INF) { return vec4f(-1.0, 0.0, 0.0, 0.0); }
  return tb_shaded_hit(f, xf, fr, o + d * t, rd, t / scale);
}

// Past a torus hit at t: the hit is taken a little before the surface, and the next search must start behind it.
fn tb_past_torus(f: TbFace, o: vec3f, d: vec3f, t: f32) -> f32 {
  let major = tb_f(f.surface + 12u);
  let minor = tb_f(f.surface + 13u);
  let eps = 2.0e-5 * (major + minor);
  // From near the torus, where f32 tells points of the shell apart.
  let shift = -dot(o, d);
  let near = o + d * shift;
  var past = t - shift;
  for (var i = 0u; i < TB_SHELL_STEPS; i++) {
    past += 16.0 * eps;
    let l = near + d * past;
    if (abs(length(vec2f(length(l.xy) - major, l.z)) - minor) >= eps) { break; }
  }
  return past + shift;
}

// tau_brep_hit for a face light passes through: the hit number 'layer' (0 the nearest) of those that show one side of the
// face, its front (side 0) or its back (side 1). A plane has one hit, the quadrics two, a torus four.
fn tau_brep_layer_hit(draw: u32, ro: vec3f, rd: vec3f, near: f32, wo: vec3f, wd: vec3f, cut: vec2f, side: u32, layer: u32) -> vec4f {
  let f = tb_face(draw);
  let xf = tb_transform(f.instance);
  let op = tb_xf_point(xf + 12u, ro);
  let dp = tb_xf_vector(xf + 12u, rd);
  let fr = tb_frame(f);
  let o = tb_local(fr, op);
  let dl = tb_local_vector(fr, dp);
  let scale = length(dl);
  if (scale == 0.0) { return vec4f(-1.0, 0.0, 0.0, 0.0); }
  let d = dl / scale;
  tb_cut = TbCut(u32(cut.x), tb_past(f.closed, cut.y), wo, wd, scale);
  var beyond = near * scale;
  var before = layer;
  for (var i = 0u; i < 4u; i++) {
    let t = tb_hit_local(f, o, d, beyond);
    if (t >= TB_INF) { break; }
    let l = o + d * t;
    let leaves = (dot(tb_normal(f, l), d) > 0.0) != ((f.flags & 1u) != 0u);
    if (leaves == (side == 1u)) {
      if (before == 0u) { return tb_shaded_hit(f, xf, fr, l, rd, t / scale); }
      before -= 1u;
    }
    beyond = t;
    if (f.kind == 4u) { beyond = tb_past_torus(f, o, d, t); }
  }
  return vec4f(-1.0, 0.0, 0.0, 0.0);
}

// How many times a ray crosses a draw's face before (side 1) or past (side 0) the plane of a cap, beyond 'near'. Before
// it is where both half-spaces hold the point, which is where the section removed what the cap closes.
fn tau_brep_crossings(draw: u32, ro: vec3f, rd: vec3f, near: f32, wo: vec3f, wd: vec3f, a: vec4f, b: vec4f, side: f32) -> f32 {
  let f = tb_face(draw);
  let xf = tb_transform(f.instance);
  let op = tb_xf_point(xf + 12u, ro);
  let dp = tb_xf_vector(xf + 12u, rd);
  let fr = tb_frame(f);
  let o = tb_local(fr, op);
  let dl = tb_local_vector(fr, dp);
  let scale = length(dl);
  if (scale == 0.0) { return 0.0; }
  let d = dl / scale;
  tb_is_counting = true;
  var shift = 0.0;
  var roots = vec4f(TB_INF);
  if (f.kind == 0u) {
    if (d.z != 0.0) { roots.x = -o.z / d.z; }
  } else {
    shift = -dot(o, d);
    if (f.kind == 4u) {
      roots = tb_torus_roots(f, o + d * shift, d);
    } else {
      roots = vec4f(tb_quadric_roots(f, o + d * shift, d), TB_INF, TB_INF);
    }
  }
  let nearest = o + d * shift;
  var crossings = 0.0;
  for (var i = 0u; i < 4u; i++) {
    let t = roots[i];
    if (t >= TB_INF || t + shift <= near * scale) { continue; }
    let l = nearest + d * t;
    if (tb_other_nappe(f, l) || !tb_trim(f, tb_uv(f, l))) { continue; }
    if (tb_beyond(a, b, wo + wd * ((t + shift) / scale), 0.0) == (side > 0.5)) { crossings += 1.0; }
  }
  return crossings;
}

// The global face index of a draw (the pick and id targets' face).
fn tau_brep_face(draw: u32) -> u32 { return tb_face(draw).global; }

// The draw's material (face-table-v1.md § 7.2): linear RGB and opacity, or Tau's grey 0.7 when not authored.
fn tau_brep_color(draw: u32) -> vec4f {
  let f = tb_face(draw);
  let instanceRecord = tb_w(5u) + f.instance * 16u;
  var index = tb_w(instanceRecord + 2u);
  if (index == TB_NONE) { index = f.material; }
  if (index >= tb_w(4u)) { return vec4f(0.7, 0.7, 0.7, 1.0); }
  let m = tb_w(6u) + index * 8u;
  if ((tb_w(m + 6u) & 1u) == 0u) { return vec4f(0.7, 0.7, 0.7, 1.0); }
  return vec4f(tb_v3(m), tb_f(m + 3u));
}

// Roughness and metallic of the draw's material, Tau's defaults when not authored.
fn tau_brep_surface(draw: u32) -> vec2f {
  let f = tb_face(draw);
  let instanceRecord = tb_w(5u) + f.instance * 16u;
  var index = tb_w(instanceRecord + 2u);
  if (index == TB_NONE) { index = f.material; }
  if (index >= tb_w(4u)) { return vec2f(0.5, 0.0); }
  let m = tb_w(6u) + index * 8u;
  if ((tb_w(m + 6u) & 1u) == 0u) { return vec2f(0.5, 0.0); }
  return vec2f(tb_f(m + 4u), tb_f(m + 5u));
}

// The draw's opacity: what the host gives its instance in place of the material's own, or that.
fn tau_brep_opacity(draw: u32) -> f32 {
  let given = tb_hf(tb_h(8u) + tb_h(tb_h(2u) + draw * ${brepHostDrawWords}u));
  if (given > 0.0) { return 1.0 - given; }
  return tau_brep_color(draw).w;
}

// 1 where a pass of the scene draws the face, else 0: pass 0 is the opaque faces, pass 1 those light passes through, and
// pass 2 the farther layer of those that can have one, the tori.
fn tau_brep_shown(draw: u32, stage: u32) -> f32 {
  if ((tau_brep_opacity(draw) < 1.0) != (stage > 0u)) { return 0.0; }
  return select(1.0, 0.0, stage == 2u && tb_face(draw).kind != 4u);
}
`;

/** The vertex entry: `tau_brep_corner(draw, fraction)`. */
export const brepTableCornerEntry =
  'fn tau_brep_corner_entry(draw: u32, fraction: vec3f) -> vec3f { return tau_brep_corner(draw, fraction); }';

/** The fragment entry: `tau_brep_hit(draw, ro, rd, near, wo, wd, cut)`. */
export const brepTableHitEntry =
  'fn tau_brep_hit_entry(draw: u32, ro: vec3f, rd: vec3f, near: f32, wo: vec3f, wd: vec3f, cut: vec2f) -> vec4f ' +
  '{ return tau_brep_hit(draw, ro, rd, near, wo, wd, cut); }';

/** The entry of a cap's count: `tau_brep_crossings(draw, ro, rd, near, wo, wd, a, b, side)`. */
export const brepTableCrossingsEntry =
  'fn tau_brep_crossings_entry(draw: u32, ro: vec3f, rd: vec3f, near: f32, wo: vec3f, wd: vec3f, a: vec4f, b: vec4f, side: f32) -> f32 ' +
  '{ return tau_brep_crossings(draw, ro, rd, near, wo, wd, a, b, side); }';

/** The entry of the grids' clip: 1 for a point of the world that the section keeps, else 0. */
export const brepTableKeptEntry =
  'fn tau_brep_kept_entry(draw: u32, point: vec3f, cut: vec2f) -> f32 ' +
  '{ return select(1.0, 0.0, tb_removed(point, vec2f(cut.x, tb_past(tb_face(draw).closed, cut.y)))); }';

/** The entry of a face light passes through: `tau_brep_layer_hit(draw, ro, rd, near, wo, wd, cut, side, layer)`. */
export const brepTableLayerHitEntry =
  'fn tau_brep_layer_hit_entry(draw: u32, ro: vec3f, rd: vec3f, near: f32, wo: vec3f, wd: vec3f, cut: vec2f, side: u32, layer: u32) -> vec4f ' +
  '{ return tau_brep_layer_hit(draw, ro, rd, near, wo, wd, cut, side, layer); }';

/** The opacity entry. */
export const brepTableOpacityEntry = 'fn tau_brep_opacity_entry(draw: u32) -> f32 { return tau_brep_opacity(draw); }';

/** The entry that leaves a face out of a scene pass: `tau_brep_shown(draw, stage)`. */
export const brepTableShownEntry =
  'fn tau_brep_shown_entry(draw: u32, stage: u32) -> f32 { return tau_brep_shown(draw, stage); }';

/** The entry of a face's orientation: 1 where its outside is the back of its surface, else 0. */
export const brepTableReversedEntry =
  'fn tau_brep_reversed_entry(draw: u32) -> f32 { return f32(tb_face(draw).flags & 1u); }';

/** The face entry: the global face index of a draw, as a float the id targets hold exactly below 2²⁴. */
export const brepTableFaceEntry = 'fn tau_brep_face_entry(draw: u32) -> f32 { return f32(tau_brep_face(draw)); }';

/** The colour entry. */
export const brepTableColorEntry = 'fn tau_brep_color_entry(draw: u32) -> vec4f { return tau_brep_color(draw); }';

/** The roughness and metallic entry. */
export const brepTableSurfaceEntry = 'fn tau_brep_surface_entry(draw: u32) -> vec2f { return tau_brep_surface(draw); }';

/**
 * The grid vertex entry: from one patch evaluation, the point in table space (column 0), the unit normal in table space
 * (column 1) and the face's `(u, v)` (column 2, `.xy`) at a grid fraction. Evaluated once a vertex in the vertex stage.
 */
export const brepTableGridVertexEntry =
  'fn tau_brep_grid_vertex_entry(instance: u32, xy: vec2f) -> mat3x3f { return tau_brep_grid_vertex(instance, xy); }';

/** The grid draw entry: the draw of the face a grid instance belongs to (its id, colour and trims). */
export const brepTableGridDrawEntry =
  'fn tau_brep_grid_draw_entry(instance: u32) -> u32 { return tb_h(tb_h(6u) + instance * ' +
  `${brepHostGridWords}u); }`;

/** The grid's trims as a cap counts them: a joint is one face's alone. */
export const brepTableGridCountedEntry =
  'fn tau_brep_grid_counted_entry(draw: u32, uv: vec2f) -> f32 ' +
  '{ tb_is_counting = true; return select(0.0, 1.0, tb_trim(tb_face(draw), uv)); }';

/** The grid trim entry: 1 where a face parameter is inside the draw's face (its box and trims), else 0. */
export const brepTableGridInsideEntry =
  'fn tau_brep_grid_inside_entry(draw: u32, uv: vec2f) -> f32 { return select(0.0, 1.0, tb_trim(tb_face(draw), uv)); }';
