/**
 * Hardware bench kit (W20): the fixed WGSL of the table programs, promoted as bench code from S6 and S7 (`wgsl.ts`;
 * their dumps are `s6-render.wgsl`, `s7-render.wgsl`, `s7-shade.wgsl`, `s7-line.wgsl` in Tau Brain) with three changes:
 *
 * - every `atan2` is the programs' own `atan2r` (X4: SwiftShader returned 0 for `atan2(0, x)` with negative `x`);
 * - `fsH`, the hierarchy trace of route B1 (S3's `B1.wgsl`, here over the table's own skip-list nodes), for H2;
 * - `vsG`/`fsG`, S4's evaluated grids over the same patches the Newton program reads, for H3.
 *
 * Nothing in this text depends on a model: tables, transforms, cuts and cameras are data. Every module and pipeline
 * is created once at start-up; this file never becomes the presenter (charter W20, W40).
 *
 * Programs in the render module:
 * - `vsA`/`fsA`: analytic faces (plane, cylinder, cone, sphere, torus), S3's B2: one instanced proxy box a face, exact
 *   ray-surface roots, even-odd trim over line, arc and monotone Bézier segments; `fsAc` counts crossings for caps.
 * - `vsB`/`fsB`: Bézier patch faces, S4's technique (a): flat sub-box proxies, bounded Newton from five seeds;
 *   `fsBc` counts crossings.
 * - `vsM`/`fsM`: the mesh baseline, same G-buffer; `fsMc` counts crossings.
 * - `vsF`/`fsCap`: the cap resolve; `fsH`: the hierarchy trace; `fsT`: the tile-list walk (D37); `vsG`/`fsG`:
 *   evaluated grids.
 *
 * The tile module (`tileWgsl`) bins and sorts the tile lists `fsT` reads, as compute passes.
 */

/** The 36 corner indices of a unit box's triangles, wound outward. */
export const boxTriangles = (): number[] => {
  const quads: Array<[number[], [number, number, number]]> = [
    [
      [0, 2, 6, 4],
      [-1, 0, 0],
    ],
    [
      [1, 5, 7, 3],
      [1, 0, 0],
    ],
    [
      [0, 4, 5, 1],
      [0, -1, 0],
    ],
    [
      [2, 3, 7, 6],
      [0, 1, 0],
    ],
    [
      [0, 1, 3, 2],
      [0, 0, -1],
    ],
    [
      [4, 6, 7, 5],
      [0, 0, 1],
    ],
  ];
  const corner = (index: number): number[] => [index % 2, Math.floor(index / 2) % 2, Math.floor(index / 4) % 2];
  const out: number[] = [];
  for (const [quad, normal] of quads) {
    for (const triangle of [
      [quad[0]!, quad[1]!, quad[2]!],
      [quad[0]!, quad[2]!, quad[3]!],
    ]) {
      const [a, b, c] = triangle.map((index) => corner(index)) as [number[], number[], number[]];
      const edge1 = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!];
      const edge2 = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!];
      const cross = [
        edge1[1]! * edge2[2]! - edge1[2]! * edge2[1]!,
        edge1[2]! * edge2[0]! - edge1[0]! * edge2[2]!,
        edge1[0]! * edge2[1]! - edge1[1]! * edge2[0]!,
      ];
      const facing = cross[0]! * normal[0] + cross[1]! * normal[1] + cross[2]! * normal[2];
      out.push(...(facing > 0 ? triangle : [triangle[0]!, triangle[2]!, triangle[1]!]));
    }
  }
  return out;
};

/**
 * The section and its cap counters, for the bench's own programs and the shipped ones under a cut (H4): half-space
 * pieces, the removed span of a ray and the counters' layout. Text for a module that declares `cam` and `INF`.
 */
export const sectionWgsl = /* wgsl */ `
// Section: hdr = (piece count, epsilon, parts, cap on), first/second half-space per piece as (normal, constant);
// a point is removed when some piece holds it in both half-spaces by more than epsilon (section-clip.ts semantics).
struct Sec { hdr: vec4f, first: array<vec4f, 8>, second: array<vec4f, 8> }
@group(0) @binding(3) var<uniform> SEC: Sec;
// Cap counters (count pipelines and the cap resolve only): per pixel and part, surface crossings past the cut.
@group(1) @binding(0) var<storage, read_write> CNT: array<atomic<u32>>;

fn holdsH(h: vec4f, p: vec3f) -> bool { return dot(h.xyz, p) - h.w > SEC.hdr.y; }
fn removedW(p: vec3f) -> bool {
  let n = u32(SEC.hdr.x);
  for (var i = 0u; i < min(n, 8u); i++) {
    if (holdsH(SEC.first[i], p) && holdsH(SEC.second[i], p)) { return true; }
  }
  return false;
}
// Removed span of piece 0 along a world ray: (lo, hi, which half-space ends it: 0 first, 1 second). Empty: lo >= hi.
fn spanH(h: vec4f, o: vec3f, d: vec3f) -> vec2f {
  let a = dot(h.xyz, o) - h.w;
  let b = dot(h.xyz, d);
  if (abs(b) < 1.0e-12) { return select(vec2f(1.0, -1.0), vec2f(-INF, INF), a > 0.0); }
  let t = -a / b;
  return select(vec2f(-INF, t), vec2f(t, INF), b > 0.0);
}
struct Cut { tExit: f32, n: vec3f, ok: bool }
fn cutOf(o: vec3f, d: vec3f) -> Cut {
  var c: Cut;
  c.ok = false;
  if (SEC.hdr.x < 0.5 || SEC.hdr.w < 0.5) { return c; }
  let s1 = spanH(SEC.first[0], o, d);
  let s2 = spanH(SEC.second[0], o, d);
  let lo = max(s1.x, s2.x);
  let hi = min(s1.y, s2.y);
  if (lo >= hi || hi <= 0.0 || hi >= INF) { return c; }
  c.ok = true;
  c.tExit = hi;
  c.n = select(SEC.second[0].xyz, SEC.first[0].xyz, s1.y <= s2.y);
  return c;
}
fn pixIndex(pos: vec2f) -> u32 { return u32(pos.y) * u32(cam.viewport.x) + u32(pos.x); }
`;

/** The render module: analytic proxies, Newton proxies, mesh baseline, crossing counts, cap resolve, hierarchy trace and evaluated grids. */
export const renderWgsl = /* wgsl */ `
struct Cam {
  viewProj: mat4x4f,
  eye: vec4f,
  right: vec4f,    // xyz, w = tan(half horizontal fov)
  up: vec4f,       // xyz, w = tan(half vertical fov)
  fwd: vec4f,
  viewport: vec4f, // width, height, near, far
}
@group(0) @binding(0) var<uniform> cam: Cam;
@group(0) @binding(1) var<storage, read> W: array<u32>;
@group(0) @binding(2) var<storage, read> XF: array<mat4x4f>; // per part: model, inverse model (rigid)
${sectionWgsl}
var<private> gM: mat4x4f;
// kept test for a part-space point (gM = the part's model matrix, set by the fragment entry)
fn keptP(p: vec3f) -> bool { return !removedW((gM * vec4f(p, 1.0)).xyz); }

fn idOf(part: u32, ordinal: u32) -> u32 { return ((part << 16u) | ordinal) + 1u; }

const PI: f32 = 3.14159265;
const TAU: f32 = 6.28318531;
const INF: f32 = 3.0e38;
const MAX_SEGS: u32 = 8192u;

// The programs' own atan2: SwiftShader returned 0 for atan2(0, x) with negative x (X4), so no builtin atan2 is used.
fn atan2r(y: f32, x: f32) -> f32 {
  if (x > 0.0) { return atan(y / x); }
  if (x < 0.0) { return select(atan(y / x) - PI, atan(y / x) + PI, y >= 0.0); }
  if (y > 0.0) { return 0.5 * PI; }
  if (y < 0.0) { return -0.5 * PI; }
  return 0.0;
}

fn lf(i: u32) -> f32 { return bitcast<f32>(W[i]); }
fn lv3(i: u32) -> vec3f { return vec3f(lf(i), lf(i + 1u), lf(i + 2u)); }
fn lv4(i: u32) -> vec4f { return vec4f(lf(i), lf(i + 1u), lf(i + 2u), lf(i + 3u)); }
fn wrapP(a: f32, lo: f32) -> f32 { let r = a - lo; return lo + r - TAU * floor(r / TAU); }

struct Face {
  kind: u32, seg: u32, segCount: u32, flags: u32, ordinal: u32, part: u32, firstPatch: u32, patchCount: u32,
  box: vec4f, o: vec3f, x: vec3f, y: vec3f, z: vec3f, p0: f32, p1: f32, bmin: vec3f, bmax: vec3f,
}
fn face(g: u32) -> Face {
  let b = W[2] + g * 32u;
  var f: Face;
  f.kind = W[b]; f.seg = W[b + 1u]; f.segCount = W[b + 2u]; f.flags = W[b + 3u];
  f.ordinal = W[b + 4u]; f.part = W[b + 5u]; f.firstPatch = W[b + 6u]; f.patchCount = W[b + 7u];
  f.box = lv4(b + 8u);
  f.o = lv3(b + 12u); f.x = lv3(b + 15u); f.y = lv3(b + 18u); f.z = lv3(b + 21u);
  f.p0 = lf(b + 24u); f.p1 = lf(b + 25u);
  f.bmin = lv3(b + 26u); f.bmax = lv3(b + 29u);
  return f;
}

fn pixelRay(frag: vec2f) -> vec3f {
  let ndc = vec2f(frag.x / cam.viewport.x * 2.0 - 1.0, 1.0 - frag.y / cam.viewport.y * 2.0);
  return normalize(cam.fwd.xyz + ndc.x * cam.right.w * cam.right.xyz + ndc.y * cam.up.w * cam.up.xyz);
}
fn depthOf(p: vec3f) -> f32 { let c = cam.viewProj * vec4f(p, 1.0); return clamp(c.z / c.w, 0.0, 1.0); }

// ------------------------------------------------------------------------------------------- trims
fn hEval(s: u32, deg: u32, t: f32) -> vec3f {
  let u = 1.0 - t;
  let p0 = lv3(s + 8u); let p1 = lv3(s + 11u); let p2 = lv3(s + 14u); let p3 = lv3(s + 17u);
  if (deg == 1u) { return u * p0 + t * p1; }
  if (deg == 2u) { return u * u * p0 + 2.0 * u * t * p1 + t * t * p2; }
  return u * u * u * p0 + 3.0 * u * u * t * p1 + 3.0 * u * t * t * p2 + t * t * t * p3;
}

// Crossings of a +u ray from uv with one segment.
fn segCross(s: u32, uv: vec2f) -> u32 {
  let ty = W[s];
  if (ty == 0u) {
    let a = vec2f(lf(s + 8u), lf(s + 9u));
    let b = vec2f(lf(s + 10u), lf(s + 11u));
    if ((a.y > uv.y) != (b.y > uv.y)) {
      let x = a.x + (uv.y - a.y) * (b.x - a.x) / (b.y - a.y);
      if (x > uv.x) { return 1u; }
    }
    return 0u;
  }
  if (ty == 1u) {
    let c = vec2f(lf(s + 8u), lf(s + 9u));
    let r = lf(s + 10u);
    let a0 = lf(s + 11u);
    let sweep = lf(s + 12u);
    let dv = uv.y - c.y;
    var n = 0u;
    if (abs(dv) < r) {
      let dx = sqrt(r * r - dv * dv);
      for (var k = 0u; k < 2u; k++) {
        let sx = select(-dx, dx, k == 0u);
        if (c.x + sx > uv.x) {
          let th = atan2r(dv, sx);
          let rel = select(wrapP(a0 - th, 0.0), wrapP(th - a0, 0.0), sweep >= 0.0);
          if (rel < abs(sweep)) { n += 1u; }
        }
      }
    }
    return n;
  }
  // monotone rational Bezier: half-open v range, then bisection on v(t) (S4)
  let bx = lv4(s + 4u);
  if (uv.y < bx.z || uv.y >= bx.w || uv.x > bx.y) { return 0u; }
  if (uv.x < bx.x) { return 1u; }
  let deg = W[s + 1u];
  let a = hEval(s, deg, 0.0);
  let e = hEval(s, deg, 1.0);
  let inc = e.y / e.z > a.y / a.z;
  var lo = 0.0;
  var hi = 1.0;
  for (var it = 0; it < 22; it++) {
    let m = 0.5 * (lo + hi);
    let q = hEval(s, deg, m);
    if ((q.y / q.z < uv.y) == inc) { lo = m; } else { hi = m; }
  }
  let q = hEval(s, deg, 0.5 * (lo + hi));
  return select(0u, 1u, q.x / q.z > uv.x);
}

fn insideLoops(f: Face, uv: vec2f) -> bool {
  if (f.segCount == 0u) { return true; }
  var crossings = 0u;
  for (var k = 0u; k < min(f.segCount, MAX_SEGS); k++) { crossings += segCross(f.seg + k * 20u, uv); }
  return (crossings & 1u) == 1u;
}

// Analytic faces: the parameter box first (S2/S3 semantics), then the loops.
fn trimA(f: Face, uv: vec2f) -> bool {
  let eu = 1.0e-5 * max(1.0, abs(f.box.y - f.box.x));
  let ev = 1.0e-5 * max(1.0, abs(f.box.w - f.box.z));
  if (uv.x < f.box.x - eu || uv.x > f.box.y + eu || uv.y < f.box.z - ev || uv.y > f.box.w + ev) { return false; }
  return insideLoops(f, uv);
}

// ------------------------------------------------------------------------------------------- analytic (B2)
fn localP(f: Face, p: vec3f) -> vec3f { let q = p - f.o; return vec3f(dot(q, f.x), dot(q, f.y), dot(q, f.z)); }
fn localD(f: Face, d: vec3f) -> vec3f { return vec3f(dot(d, f.x), dot(d, f.y), dot(d, f.z)); }

fn uvOf(f: Face, l: vec3f) -> vec2f {
  let u = wrapP(atan2r(l.y, l.x), f.box.x);
  switch f.kind {
    case 0u: { return l.xy; }
    case 1u: { return vec2f(u, l.z); }
    case 2u: { return vec2f(u, (length(l.xy) - f.p0) * sin(f.p1) + l.z * cos(f.p1)); }
    case 3u: { return vec2f(u, asin(clamp(l.z / length(l), -1.0, 1.0))); }
    default: { return vec2f(u, wrapP(atan2r(l.z, length(l.xy) - f.p0), f.box.z)); }
  }
}

fn torusTrim(f: Face, l: vec3f) -> bool {
  if (trimA(f, uvOf(f, l))) { return true; }
  // spindle torus (minor > major): the point may carry u + pi with R + r cos v < 0
  if (f.p1 > f.p0) {
    let u2 = wrapP(atan2r(l.y, l.x) + PI, f.box.x);
    let v2 = wrapP(atan2r(l.z, -length(l.xy) - f.p0), f.box.z);
    return trimA(f, vec2f(u2, v2));
  }
  return false;
}

fn normalA(f: Face, l: vec3f) -> vec3f {
  var n: vec3f;
  switch f.kind {
    case 0u: { n = vec3f(0.0, 0.0, 1.0); }
    case 1u: { n = normalize(vec3f(l.xy, 0.0)); }
    case 2u: { n = vec3f(normalize(l.xy) * cos(f.p1), -sin(f.p1)); }
    case 3u: { n = normalize(l); }
    default: { n = normalize(vec3f(l.xy - normalize(l.xy) * f.p0, l.z)); }
  }
  return f.x * n.x + f.y * n.y + f.z * n.z;
}

// Roots of a t^2 + 2 b t + c, ascending; INF when none (S3).
fn quad(a: f32, b: f32, c: f32) -> vec2f {
  let disc = b * b - a * c;
  if (disc < 0.0 || a == 0.0) { return vec2f(INF); }
  let s = sqrt(disc);
  let q = -(b + select(-s, s, b >= 0.0));
  let r1 = q / a;
  let r2 = select(c / q, r1, q == 0.0);
  return vec2f(min(r1, r2), max(r1, r2));
}

// Nearest trimmed hit of one analytic face (ray in part space), or INF. S3's b_hitFace with S6's trims.
fn hitA(f: Face, ro: vec3f, rd: vec3f) -> f32 {
  let o0 = localP(f, ro);
  let d = localD(f, rd);
  if (f.kind == 0u) {
    if (d.z == 0.0) { return INF; }
    let t = -o0.z / d.z;
    if (t > 1.0e-4 && trimA(f, (o0 + d * t).xy) && keptP(ro + rd * t)) { return t; }
    return INF;
  }
  let ts = -dot(o0, d);
  let o = o0 + d * ts;
  if (f.kind == 4u) {
    let R = f.p0;
    let r = f.p1;
    let bs = quad(1.0, dot(o, d), dot(o, o) - (R + r) * (R + r));
    if (bs.x >= INF) { return INF; }
    var t = max(bs.x, 1.0e-4 - ts);
    let tEnd = bs.y;
    for (var i = 0u; i < 256u; i++) {
      if (t > tEnd) { break; }
      let l = o + d * t;
      let s = length(vec2f(length(l.xy) - R, l.z)) - r;
      if (abs(s) < 2.0e-4) {
        if (torusTrim(f, l) && keptP(ro + rd * (t + ts))) { return t + ts; }
        t += 0.02;
        continue;
      }
      t += abs(s);
    }
    return INF;
  }
  var roots: vec2f;
  switch f.kind {
    case 1u: { roots = quad(dot(d.xy, d.xy), dot(o.xy, d.xy), dot(o.xy, o.xy) - f.p0 * f.p0); }
    case 2u: {
      let k = tan(f.p1);
      let R = f.p0;
      roots = quad(dot(d.xy, d.xy) - k * k * d.z * d.z, dot(o.xy, d.xy) - k * d.z * (R + k * o.z), dot(o.xy, o.xy) - (R + k * o.z) * (R + k * o.z));
    }
    default: { roots = quad(1.0, dot(o, d), dot(o, o) - f.p0 * f.p0); }
  }
  for (var k = 0u; k < 2u; k++) {
    let t = roots[k];
    if (t >= INF) { continue; }
    let tw = t + ts;
    if (tw <= 1.0e-4) { continue; }
    let l = o + d * t;
    if (f.kind == 2u && f.p0 + tan(f.p1) * l.z < 0.0) { continue; }
    if (trimA(f, uvOf(f, l)) && keptP(ro + rd * tw)) { return tw; }
  }
  return INF;
}

// Every trimmed crossing of one analytic face with the part-space ray beyond tMin (ray parity for caps; no clip).
fn countA(f: Face, ro: vec3f, rd: vec3f, tMin: f32) -> u32 {
  // returns crossings past tMin in the low 16 bits and crossings between the eye and tMin in the high 16 bits
  let o0 = localP(f, ro);
  let d = localD(f, rd);
  var n = 0u;
  if (f.kind == 0u) {
    if (d.z == 0.0) { return 0u; }
    let t = -o0.z / d.z;
    if (t > 1.0e-4 && trimA(f, (o0 + d * t).xy)) { n = select(65536u, 1u, t > tMin); }
    return n;
  }
  let ts = -dot(o0, d);
  let o = o0 + d * ts;
  if (f.kind == 4u) {
    let R = f.p0;
    let r = f.p1;
    let bs = quad(1.0, dot(o, d), dot(o, o) - (R + r) * (R + r));
    if (bs.x >= INF) { return 0u; }
    var t = max(bs.x, 1.0e-4 - ts);
    let tEnd = bs.y;
    for (var i = 0u; i < 384u; i++) {
      if (t > tEnd) { break; }
      let l = o + d * t;
      let s = length(vec2f(length(l.xy) - R, l.z)) - r;
      if (abs(s) < 2.0e-4) {
        if (torusTrim(f, l)) { n += select(65536u, 1u, t + ts > tMin); }
        t += 0.02;
        continue;
      }
      t += abs(s);
    }
    return n;
  }
  var roots: vec2f;
  switch f.kind {
    case 1u: { roots = quad(dot(d.xy, d.xy), dot(o.xy, d.xy), dot(o.xy, o.xy) - f.p0 * f.p0); }
    case 2u: {
      let k = tan(f.p1);
      let R = f.p0;
      roots = quad(dot(d.xy, d.xy) - k * k * d.z * d.z, dot(o.xy, d.xy) - k * d.z * (R + k * o.z), dot(o.xy, o.xy) - (R + k * o.z) * (R + k * o.z));
    }
    default: { roots = quad(1.0, dot(o, d), dot(o, o) - f.p0 * f.p0); }
  }
  for (var k = 0u; k < 2u; k++) {
    let t = roots[k];
    if (t >= INF) { continue; }
    let tw = t + ts;
    if (tw <= 1.0e-4) { continue; }
    let l = o + d * t;
    if (f.kind == 2u && f.p0 + tan(f.p1) * l.z < 0.0) { continue; }
    if (trimA(f, uvOf(f, l))) { n += select(65536u, 1u, tw > tMin); }
  }
  return n;
}

const BOX = array<u32, 36>(${boxTriangles().join('u, ')}u);

fn boxCorner(vi: u32, mn: vec3f, mx: vec3f, M: mat4x4f) -> vec4f {
  let c = BOX[vi];
  let fr = vec3f(f32(c & 1u), f32((c >> 1u) & 1u), f32((c >> 2u) & 1u));
  var p = (M * vec4f(mix(mn, mx, fr), 1.0)).xyz;
  // half-pixel inflation at the corner's depth (S4 defect 1), along the box's own axes
  let z = max(dot(p - cam.eye.xyz, cam.fwd.xyz), 1.0e-3);
  let grow = (2.0 * fr - 1.0) * (z * cam.up.w / cam.viewport.y);
  p += (M * vec4f(grow, 0.0)).xyz;
  return cam.viewProj * vec4f(p, 1.0);
}

struct GOut { @builtin(frag_depth) depth: f32, @location(0) g0: vec4f, @location(1) id: u32 }
struct AOut { @builtin(position) pos: vec4f, @interpolate(flat) @location(0) g: u32 }

@vertex fn vsA(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> AOut {
  let f = face(ii);
  var out: AOut;
  out.g = ii;
  if (f.kind > 4u) { out.pos = vec4f(2.0, 2.0, 2.0, 1.0); return out; }
  out.pos = boxCorner(vi, f.bmin, f.bmax, XF[2u * f.part]);
  return out;
}

@fragment fn fsA(in: AOut) -> GOut {
  let f = face(in.g);
  let M = XF[2u * f.part];
  let Mi = XF[2u * f.part + 1u];
  let rdW = pixelRay(in.pos.xy);
  let roW = cam.eye.xyz;
  let ro = (Mi * vec4f(roW, 1.0)).xyz;
  let rd = (Mi * vec4f(rdW, 0.0)).xyz;
  gM = M;
  let t = hitA(f, ro, rd);
  if (t >= INF) { discard; }
  let n = normalA(f, localP(f, ro + rd * t));
  var out: GOut;
  out.depth = depthOf(roW + rdW * t);
  out.g0 = vec4f(t, normalize((M * vec4f(n, 0.0)).xyz));
  out.id = idOf(f.part, f.ordinal);
  return out;
}

// Cap count, analytic faces: crossings along the pixel ray past the cut exit (low 16 bits) and before it (high 16
// bits), added to the part's counter.
@fragment fn fsAc(in: AOut) {
  let f = face(in.g);
  let Mi = XF[2u * f.part + 1u];
  let rdW = pixelRay(in.pos.xy);
  let roW = cam.eye.xyz;
  let c = cutOf(roW, rdW);
  if (!c.ok) { return; }
  let ro = (Mi * vec4f(roW, 1.0)).xyz;
  let rd = (Mi * vec4f(rdW, 0.0)).xyz;
  let n = countA(f, ro, rd, c.tExit);
  if (n > 0u) { atomicAdd(&CNT[pixIndex(in.pos.xy) * u32(SEC.hdr.z) + f.part], n); }
}

// ------------------------------------------------------------------------------------------- Bezier patches (S4 (a))
struct SurfEval { p: vec3f, du: vec3f, dv: vec3f }
const MAXDEG: u32 = 15u;
fn basisN(n: u32, t: f32) -> array<f32, 16> {
  var b: array<f32, 16>;
  b[0] = 1.0;
  let s = 1.0 - t;
  for (var k = 1u; k <= n; k++) {
    for (var i = k; i >= 1u; i--) { b[i] = s * b[i] + t * b[i - 1u]; }
    b[0] = s * b[0];
  }
  return b;
}
fn dbasisN(n: u32, t: f32) -> array<f32, 16> {
  var d: array<f32, 16>;
  if (n == 0u) { return d; }
  let lo = basisN(n - 1u, t);
  let fn_ = f32(n);
  for (var i = 0u; i <= n; i++) {
    var a = 0.0;
    var b = 0.0;
    if (i >= 1u) { a = lo[i - 1u]; }
    if (i < n) { b = lo[i]; }
    d[i] = fn_ * (a - b);
  }
  return d;
}
fn evalPatch(pb: u32, u: f32, v: f32) -> SurfEval {
  let du_ = min(W[pb], MAXDEG);
  let dv_ = min(W[pb + 1u], MAXDEG);
  let cp = W[pb + 3u];
  let bu = basisN(du_, u);
  let bv = basisN(dv_, v);
  let dbu = dbasisN(du_, u);
  let dbv = dbasisN(dv_, v);
  var h = vec4f(0.0);
  var hu = vec4f(0.0);
  var hv = vec4f(0.0);
  let nu = W[pb] + 1u;
  for (var j = 0u; j <= dv_; j++) {
    var row = vec4f(0.0);
    var rowd = vec4f(0.0);
    for (var i = 0u; i <= du_; i++) {
      let c = lv4(cp + (j * nu + i) * 4u);
      row += bu[i] * c;
      rowd += dbu[i] * c;
    }
    h += bv[j] * row;
    hu += bv[j] * rowd;
    hv += dbv[j] * row;
  }
  let p = h.xyz / h.w;
  return SurfEval(p, (hu.xyz - p * hu.w) / h.w, (hv.xyz - p * hv.w) / h.w);
}

struct BOut { @builtin(position) pos: vec4f, @interpolate(flat) @location(0) px: u32 }

@vertex fn vsB(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> BOut {
  let x = W[7] + ii * 16u;
  var out: BOut;
  out.px = ii;
  out.pos = boxCorner(vi, lv3(x + 8u), lv3(x + 12u), XF[2u * W[x + 1u]]);
  return out;
}

const SEEDS = array<vec2f, 5>(vec2f(0.5, 0.5), vec2f(0.15, 0.15), vec2f(0.85, 0.15), vec2f(0.15, 0.85), vec2f(0.85, 0.85));
const NSEEDS: u32 = 5u;
const MAXIT: u32 = 10u;
const EPS_F: f32 = 1e-3;

@fragment fn fsB(in: BOut) -> GOut {
  let x = W[7] + in.px * 16u;
  let pi = W[x];
  let part = W[x + 1u];
  let sub = lv4(x + 4u);
  let pb = W[5] + pi * 16u;
  let g = W[pb + 2u];
  let dom = lv4(pb + 4u);
  let f = face(g);
  let M = XF[2u * part];
  let Mi = XF[2u * part + 1u];
  let dW = pixelRay(in.pos.xy);
  let oW = cam.eye.xyz;
  let o = (Mi * vec4f(oW, 1.0)).xyz;
  let d = (Mi * vec4f(dW, 0.0)).xyz;
  gM = M;
  var n1: vec3f;
  if (abs(d.x) > abs(d.y) && abs(d.x) > abs(d.z)) { n1 = vec3f(d.y, -d.x, 0.0); } else { n1 = vec3f(0.0, d.z, -d.y); }
  n1 = normalize(n1);
  let n2 = cross(d, n1);
  let lo = vec2f(sub.x, sub.z);
  let span = vec2f(sub.y - sub.x, sub.w - sub.z);
  let outLo = min(lo - 0.5 * span, vec2f(-0.25));
  let outHi = max(lo + 1.5 * span, vec2f(1.25));
  let eps = 1e-4 * span;
  var bestT = INF;
  var best: SurfEval;
  for (var s = 0u; s < NSEEDS; s++) {
    var uv = lo + SEEDS[s] * span;
    var conv = false;
    var e: SurfEval;
    for (var it = 0u; it < MAXIT; it++) {
      e = evalPatch(pb, uv.x, uv.y);
      let r = e.p - o;
      let F = vec2f(dot(n1, r), dot(n2, r));
      if (max(abs(F.x), abs(F.y)) < EPS_F) { conv = true; break; }
      let a = dot(n1, e.du);
      let b = dot(n1, e.dv);
      let c = dot(n2, e.du);
      let dd = dot(n2, e.dv);
      let det = a * dd - b * c;
      if (abs(det) < 1e-20) { break; }
      uv -= vec2f(dd * F.x - b * F.y, -c * F.x + a * F.y) / det;
      if (any(uv < outLo) || any(uv > outHi)) { break; }
    }
    let slack = vec2f(4.0 * EPS_F / max(length(e.du), 1e-6), 4.0 * EPS_F / max(length(e.dv), 1e-6)) + eps;
    if (conv && all(uv >= lo - slack) && all(uv <= lo + span + slack)) {
      let t = dot(e.p - o, d);
      let fuv = vec2f(mix(dom.x, dom.y, uv.x), mix(dom.z, dom.w, uv.y));
      if (t > 0.0 && t < bestT && insideLoops(f, fuv) && keptP(o + d * t)) { bestT = t; best = e; break; }
    }
  }
  if (bestT >= INF) { discard; }
  var out: GOut;
  out.depth = depthOf(oW + dW * bestT);
  out.g0 = vec4f(bestT, normalize((M * vec4f(normalize(cross(best.du, best.dv)), 0.0)).xyz));
  out.id = idOf(f.part, f.ordinal);
  return out;
}

// Cap count, Bezier proxies: every distinct converged root inside this proxy's half-open sub-box (so a root on a
// shared sub-box border counts once), trimmed, past the cut exit.
@fragment fn fsBc(in: BOut) {
  let x = W[7] + in.px * 16u;
  let pi = W[x];
  let part = W[x + 1u];
  let sub = lv4(x + 4u);
  let pb = W[5] + pi * 16u;
  let g = W[pb + 2u];
  let dom = lv4(pb + 4u);
  let f = face(g);
  let Mi = XF[2u * part + 1u];
  let dW = pixelRay(in.pos.xy);
  let oW = cam.eye.xyz;
  let c = cutOf(oW, dW);
  if (!c.ok) { return; }
  let o = (Mi * vec4f(oW, 1.0)).xyz;
  let d = (Mi * vec4f(dW, 0.0)).xyz;
  var n1: vec3f;
  if (abs(d.x) > abs(d.y) && abs(d.x) > abs(d.z)) { n1 = vec3f(d.y, -d.x, 0.0); } else { n1 = vec3f(0.0, d.z, -d.y); }
  n1 = normalize(n1);
  let n2 = cross(d, n1);
  let lo = vec2f(sub.x, sub.z);
  let span = vec2f(sub.y - sub.x, sub.w - sub.z);
  let outLo = min(lo - 0.5 * span, vec2f(-0.25));
  let outHi = max(lo + 1.5 * span, vec2f(1.25));
  var found = array<f32, 5>(INF, INF, INF, INF, INF);
  var nf = 0u;
  for (var s = 0u; s < NSEEDS; s++) {
    var uv = lo + SEEDS[s] * span;
    var conv = false;
    var e: SurfEval;
    for (var it = 0u; it < MAXIT; it++) {
      e = evalPatch(pb, uv.x, uv.y);
      let r = e.p - o;
      let F = vec2f(dot(n1, r), dot(n2, r));
      if (max(abs(F.x), abs(F.y)) < EPS_F) { conv = true; break; }
      let a = dot(n1, e.du);
      let b = dot(n1, e.dv);
      let cc = dot(n2, e.du);
      let dd = dot(n2, e.dv);
      let det = a * dd - b * cc;
      if (abs(det) < 1e-20) { break; }
      uv -= vec2f(dd * F.x - b * F.y, -cc * F.x + a * F.y) / det;
      if (any(uv < outLo) || any(uv > outHi)) { break; }
    }
    if (!conv || any(uv < lo) || any(uv >= lo + span)) { continue; }
    let t = dot(e.p - o, d);
    if (t <= 0.0) { continue; }
    var dup = false;
    for (var k = 0u; k < nf; k++) { if (abs(found[k] - t) < 1.0e-2) { dup = true; } }
    if (dup) { continue; }
    let fuv = vec2f(mix(dom.x, dom.y, uv.x), mix(dom.z, dom.w, uv.y));
    if (insideLoops(f, fuv)) { found[nf] = t; nf += 1u; }
  }
  var n = 0u;
  for (var k = 0u; k < nf; k++) { n += select(65536u, 1u, found[k] > c.tExit); }
  if (n > 0u) { atomicAdd(&CNT[pixIndex(in.pos.xy) * u32(SEC.hdr.z) + part], n); }
}

// ------------------------------------------------------------------------------------------- mesh (comparison)
struct MOut { @builtin(position) pos: vec4f, @location(0) world: vec3f, @location(1) n: vec3f, @interpolate(flat) @location(2) id: u32 }
@vertex fn vsM(@location(0) p: vec3f, @location(1) n: vec3f, @location(2) id: u32, @location(3) part: u32) -> MOut {
  let M = XF[2u * part];
  let w = (M * vec4f(p, 1.0)).xyz;
  var out: MOut;
  out.pos = cam.viewProj * vec4f(w, 1.0);
  out.world = w;
  out.n = (M * vec4f(n, 0.0)).xyz;
  out.id = id;
  return out;
}
struct MFrag { @location(0) g0: vec4f, @location(1) id: u32 }
@fragment fn fsM(in: MOut) -> MFrag {
  if (removedW(in.world)) { discard; }
  var out: MFrag;
  out.g0 = vec4f(length(in.world - cam.eye.xyz), normalize(in.n));
  out.id = in.id;
  return out;
}
// Cap count, mesh: one per triangle fragment, past the cut exit in the low half and before it in the high half (the
// stencil count's parity; rasterization is watertight).
@fragment fn fsMc(in: MOut) {
  let d = normalize(in.world - cam.eye.xyz);
  let c = cutOf(cam.eye.xyz, d);
  if (!c.ok) { return; }
  let n = select(65536u, 1u, length(in.world - cam.eye.xyz) > c.tExit);
  atomicAdd(&CNT[pixIndex(in.pos.xy) * u32(SEC.hdr.z) + (in.id - 1u) / 65536u], n);
}

// Cap resolve: a full-screen pass; where the cut exit point has an odd crossing count for some part, write the cap
// into the G-buffer (depth-tested against the kept surfaces). Id: bit 31 cap, bit 30 overlap, part in bits 16..29.
struct FOut { @builtin(position) pos: vec4f }
@vertex fn vsF(@builtin(vertex_index) vi: u32) -> FOut {
  let p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  var o: FOut;
  o.pos = vec4f(p[vi], 0.0, 1.0);
  return o;
}
@fragment fn fsCap(in: FOut) -> GOut {
  let rdW = pixelRay(in.pos.xy);
  let c = cutOf(cam.eye.xyz, rdW);
  if (!c.ok) { discard; }
  let P = u32(SEC.hdr.z);
  let base = pixIndex(in.pos.xy) * P;
  var first = 0xffffffffu;
  var odd = 0u;
  for (var p = 0u; p < P; p++) {
    // inside when the crossings are odd both past the cut point and between it and the eye (two-ray vote)
    let v = atomicLoad(&CNT[base + p]);
    if ((v & 1u) == 1u && ((v >> 16u) & 1u) == 1u) {
      odd += 1u;
      if (first == 0xffffffffu) { first = p; }
    }
  }
  if (odd == 0u) { discard; }
  var out: GOut;
  out.depth = depthOf(cam.eye.xyz + rdW * c.tExit);
  out.g0 = vec4f(c.tExit, normalize(c.n));
  out.id = 0x80000000u | select(0u, 0x40000000u, odd > 1u) | (first << 16u);
  return out;
}
// ------------------------------------------------------------------------------------------- hierarchy trace (B1, H2)
// One full-screen pass. Each part's skip-list hierarchy (the table's own nodes) is walked; analytic faces in a hit
// leaf are intersected exactly and the nearest trimmed hit is kept. Freeform faces are not in this walk: the bench
// draws their Newton proxies in the same pass, and the depth test resolves the two.
fn boxHit(mn: vec3f, mx: vec3f, ro: vec3f, inv: vec3f, tMax: f32) -> bool {
  let pad = 1.0e-3 * max(1.0, length(mx - mn));
  let t0 = (mn - vec3f(pad) - ro) * inv;
  let t1 = (mx + vec3f(pad) - ro) * inv;
  let lo = min(t0, t1);
  let hi = max(t0, t1);
  let near = max(max(lo.x, lo.y), lo.z);
  let far = min(min(hi.x, hi.y), hi.z);
  return far >= max(near, 0.0) && near < tMax;
}
@fragment fn fsH(in: FOut) -> GOut {
  let rdW = pixelRay(in.pos.xy);
  let roW = cam.eye.xyz;
  var bestT = INF;
  var bestG = 0u;
  let partCount = W[9];
  let partDirectory = W[13];
  for (var p = 0u; p < partCount; p++) {
    let first = W[partDirectory + p * 4u];
    let end = first + W[partDirectory + p * 4u + 1u];
    let Mi = XF[2u * p + 1u];
    gM = XF[2u * p];
    let ro = (Mi * vec4f(roW, 1.0)).xyz;
    let rd = (Mi * vec4f(rdW, 0.0)).xyz;
    let inv = 1.0 / rd;
    var n = first;
    for (var guard = 0u; guard < 262144u; guard++) {
      if (n >= end) { break; }
      let b = W[11] + n * 8u;
      if (!boxHit(lv3(b), lv3(b + 4u), ro, inv, bestT)) { n = W[b + 3u]; continue; }
      let leaf = W[b + 7u];
      if (leaf == 0u) { n += 1u; continue; }
      let count = leaf >> 24u;
      let firstRef = leaf & 0xffffffu;
      for (var k = 0u; k < count; k++) {
        let g = W[W[12] + firstRef + k];
        let f = face(g);
        if (f.kind <= 4u) {
          let t = hitA(f, ro, rd);
          if (t < bestT) { bestT = t; bestG = g; }
        }
      }
      n = W[b + 3u];
    }
  }
  if (bestT >= INF) { discard; }
  let f = face(bestG);
  let M = XF[2u * f.part];
  let Mi = XF[2u * f.part + 1u];
  let ro = (Mi * vec4f(roW, 1.0)).xyz;
  let rd = (Mi * vec4f(rdW, 0.0)).xyz;
  let n = normalA(f, localP(f, ro + rd * bestT));
  var out: GOut;
  out.depth = depthOf(roW + rdW * bestT);
  out.g0 = vec4f(bestT, normalize((M * vec4f(n, 0.0)).xyz));
  out.id = idOf(f.part, f.ordinal);
  return out;
}

// ------------------------------------------------------------------------------------------- tile lists (D37, E4)
// One full-screen pass over 16 px tile candidate lists that tileWgsl's compute passes bin and sort front to back for
// this camera: each list holds the analytic faces whose projected world box touches the tile, nearest box first.
// The walk stops at the first entry whose box starts beyond the nearest hit along the view axis. A tile whose list
// overflowed walks the part hierarchies instead, so the frame stays exact. Freeform faces are drawn by their Newton
// proxies in the same pass, as with the hierarchy trace. Layout of TLR: 0 tiles across, 1 tiles down, 2 capacity,
// 3 reserved, then one count a tile, then capacity entries a tile (face index), then capacity keys a tile (f32 bits).
@group(1) @binding(1) var<storage, read> TLR: array<u32>;
const TILE: f32 = 16.0;
fn nearestHierarchy(roW: vec3f, rdW: vec3f) -> vec2u {
  var bestT = INF;
  var bestG = 0u;
  let partCount = W[9];
  let partDirectory = W[13];
  for (var p = 0u; p < partCount; p++) {
    let first = W[partDirectory + p * 4u];
    let end = first + W[partDirectory + p * 4u + 1u];
    let Mi = XF[2u * p + 1u];
    gM = XF[2u * p];
    let ro = (Mi * vec4f(roW, 1.0)).xyz;
    let rd = (Mi * vec4f(rdW, 0.0)).xyz;
    let inv = 1.0 / rd;
    var n = first;
    for (var guard = 0u; guard < 262144u; guard++) {
      if (n >= end) { break; }
      let b = W[11] + n * 8u;
      if (!boxHit(lv3(b), lv3(b + 4u), ro, inv, bestT)) { n = W[b + 3u]; continue; }
      let leaf = W[b + 7u];
      if (leaf == 0u) { n += 1u; continue; }
      let count = leaf >> 24u;
      let firstRef = leaf & 0xffffffu;
      for (var k = 0u; k < count; k++) {
        let g = W[W[12] + firstRef + k];
        let f = face(g);
        if (f.kind <= 4u) {
          let t = hitA(f, ro, rd);
          if (t < bestT) { bestT = t; bestG = g; }
        }
      }
      n = W[b + 3u];
    }
  }
  return vec2u(bitcast<u32>(bestT), bestG);
}
@fragment fn fsT(in: FOut) -> GOut {
  let rdW = pixelRay(in.pos.xy);
  let roW = cam.eye.xyz;
  let tilesX = TLR[0];
  let tiles = tilesX * TLR[1];
  let capacity = TLR[2];
  let tile = u32(in.pos.y / TILE) * tilesX + u32(in.pos.x / TILE);
  let count = TLR[4u + tile];
  var bestT = INF;
  var bestG = 0u;
  if (count > capacity) {
    let hit = nearestHierarchy(roW, rdW);
    bestT = bitcast<f32>(hit.x);
    bestG = hit.y;
  } else {
    // a hit at ray distance t lies at view depth t * along; a box whose nearest corner is deeper holds no nearer hit
    let along = dot(rdW, cam.fwd.xyz);
    let entries = 4u + tiles + tile * capacity;
    let keys = 4u + tiles + tiles * capacity + tile * capacity;
    for (var k = 0u; k < count; k++) {
      if (bitcast<f32>(TLR[keys + k]) > bestT * along) { break; }
      let g = TLR[entries + k];
      let f = face(g);
      let Mi = XF[2u * f.part + 1u];
      gM = XF[2u * f.part];
      let ro = (Mi * vec4f(roW, 1.0)).xyz;
      let rd = (Mi * vec4f(rdW, 0.0)).xyz;
      if (!boxHit(f.bmin, f.bmax, ro, 1.0 / rd, bestT)) { continue; }
      let t = hitA(f, ro, rd);
      if (t < bestT) { bestT = t; bestG = g; }
    }
  }
  if (bestT >= INF) { discard; }
  let f = face(bestG);
  let M = XF[2u * f.part];
  let Mi = XF[2u * f.part + 1u];
  let ro = (Mi * vec4f(roW, 1.0)).xyz;
  let rd = (Mi * vec4f(rdW, 0.0)).xyz;
  let n = normalA(f, localP(f, ro + rd * bestT));
  var out: GOut;
  out.depth = depthOf(roW + rdW * bestT);
  out.g0 = vec4f(bestT, normalize((M * vec4f(n, 0.0)).xyz));
  out.id = idOf(f.part, f.ordinal);
  return out;
}

// ------------------------------------------------------------------------------------------- evaluated grids (S4, H3)
// One instanced draw over all Bézier patches; each instance is a gridN x gridN parameter grid evaluated in the
// vertex stage. The fragment stage trim-tests the interpolated parameter. Rasterized depth; no stitching at shared
// edges (S4 stitched them), so cracks one pixel wide are possible between patches.
override gridN: u32 = 16u;
struct GridOut { @builtin(position) pos: vec4f, @location(0) world: vec3f, @location(1) uv: vec2f, @interpolate(flat) @location(2) gridPatch: u32 }
const CELL_U = array<u32, 6>(0u, 1u, 1u, 0u, 1u, 0u);
const CELL_V = array<u32, 6>(0u, 0u, 1u, 0u, 1u, 1u);
@vertex fn vsG(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> GridOut {
  let pb = W[5] + ii * 16u;
  let cell = vi / 6u;
  let corner = vi % 6u;
  let uv = vec2f(f32(cell % gridN + CELL_U[corner]), f32(cell / gridN + CELL_V[corner])) / f32(gridN);
  let f = face(W[pb + 2u]);
  let e = evalPatch(pb, uv.x, uv.y);
  let w = (XF[2u * f.part] * vec4f(e.p, 1.0)).xyz;
  var out: GridOut;
  out.pos = cam.viewProj * vec4f(w, 1.0);
  out.world = w;
  out.uv = uv;
  out.gridPatch = ii;
  return out;
}
@fragment fn fsG(in: GridOut) -> MFrag {
  let pb = W[5] + in.gridPatch * 16u;
  let f = face(W[pb + 2u]);
  let dom = lv4(pb + 4u);
  let fuv = vec2f(mix(dom.x, dom.y, in.uv.x), mix(dom.z, dom.w, in.uv.y));
  if (!insideLoops(f, fuv) || removedW(in.world)) { discard; }
  let e = evalPatch(pb, in.uv.x, in.uv.y);
  let n = (XF[2u * f.part] * vec4f(normalize(cross(e.du, e.dv)), 0.0)).xyz;
  var out: MFrag;
  out.g0 = vec4f(length(in.world - cam.eye.xyz), normalize(n));
  out.id = idOf(f.part, f.ordinal);
  return out;
}
`;

/** The shading pass: lighting from the G-buffer, id-change lines, silhouettes, palette colour. */
export const shadeWgsl = /* wgsl */ `
@group(0) @binding(0) var g0: texture_2d<f32>;
@group(0) @binding(1) var gid: texture_2d<u32>;
// PAL: linear RGB per palette entry. FPI[part] = offset of the part's per-face palette indices in FPI.
@group(0) @binding(2) var<storage, read> PAL: array<vec4f>;
@group(0) @binding(3) var<storage, read> FPI: array<u32>;
// mode bit 0: id-change lines (S6); bit 1: silhouettes from depth; bit 2: palette colour (else S6's blue grey).
// vp = (width, height, tan half fov y, unused)
struct SP { mode: u32, parts: u32, pad0: u32, pad1: u32, vp: vec4f }
@group(0) @binding(4) var<uniform> sp: SP;
struct VOut { @builtin(position) pos: vec4f }
struct SOut { @location(0) col: vec4f, @location(1) flags: u32 }
@vertex fn vsS(@builtin(vertex_index) vi: u32) -> VOut {
  let p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  var o: VOut;
  o.pos = vec4f(p[vi], 0.0, 1.0);
  return o;
}
fn idAt(c: vec2i) -> u32 {
  let dim = vec2i(textureDimensions(gid));
  return textureLoad(gid, clamp(c, vec2i(0), dim - 1), 0).r;
}
fn tAt(c: vec2i) -> f32 {
  let dim = vec2i(textureDimensions(gid));
  return textureLoad(g0, clamp(c, vec2i(0), dim - 1), 0).x;
}
fn toSrgb(c: vec3f) -> vec3f {
  let lo = c * 12.92;
  let hi = 1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055;
  return select(hi, lo, c <= vec3f(0.0031308));
}
fn baseColour(id: u32) -> vec3f {
  if ((sp.mode & 4u) == 0u) { return vec3f(0.62, 0.70, 0.80); }
  if ((id & 0x80000000u) != 0u) {
    let part = (id >> 16u) & 0x3fffu;
    return PAL[FPI[FPI[part]]].rgb * 0.75; // cap: part colour, darkened (palette of face 0 of the part)
  }
  let part = (id - 1u) >> 16u;
  let ord = (id - 1u) & 0xffffu;
  return PAL[FPI[FPI[part] + ord]].rgb;
}
@fragment fn fsS(in: VOut) -> SOut {
  let c = vec2i(in.pos.xy);
  let id = idAt(c);
  var o: SOut;
  o.flags = 0u;
  if (id == 0u) {
    let t = in.pos.y / f32(textureDimensions(gid).y);
    o.col = vec4f(mix(vec3f(0.97), vec3f(0.86, 0.88, 0.91), t), 1.0);
    return o;
  }
  let g = textureLoad(g0, c, 0);
  let n = normalize(g.yzw);
  let l1 = abs(dot(n, normalize(vec3f(0.35, -0.55, 0.75))));
  let l2 = abs(dot(n, normalize(vec3f(-0.7, 0.4, 0.2))));
  var col = baseColour(id) * (0.28 + 0.55 * l1 + 0.22 * l2);
  if ((id & 0x80000000u) != 0u) {
    // the mesh caps' look, roughly: diagonal hatch; overlap in red
    let h = (c.x + c.y) % 10;
    if (h < 2) { col *= 0.7; }
    if ((id & 0x40000000u) != 0u) { col = vec3f(0.85, 0.15, 0.1); }
  }
  if ((sp.mode & 1u) != 0u) {
    let edge = idAt(c + vec2i(1, 0)) != id || idAt(c + vec2i(0, 1)) != id || idAt(c - vec2i(1, 0)) != id || idAt(c - vec2i(0, 1)) != id;
    if (edge) { col = vec3f(0.12, 0.13, 0.16); }
  }
  if ((sp.mode & 2u) != 0u) {
    // occluding contour: a 4-neighbour is background or lies clearly behind this pixel (depth jump), drawn on the
    // nearer side so it sits on the occluding face
    let t0 = g.x;
    let fp = t0 * 2.0 * sp.vp.z / sp.vp.y;
    let jump = 6.0 * fp + 0.004 * t0;
    var sil = false;
    let offs = array<vec2i, 4>(vec2i(1, 0), vec2i(-1, 0), vec2i(0, 1), vec2i(0, -1));
    for (var k = 0; k < 4; k++) {
      let q = c + offs[k];
      let iq = idAt(q);
      if (iq == 0u || tAt(q) - t0 > jump) { sil = true; }
    }
    if (sil) { col = vec3f(0.10, 0.11, 0.14); o.flags = 1u; }
  }
  o.col = vec4f(toSrgb(col), 1.0);
  return o;
}
`;

/**
 * Fat edge lines (S7): one instanced quad a polyline segment, screen-space width, analytic transverse coverage,
 * visibility by comparing the line point's ray distance with the G-buffer (3 x 3 maximum plus two pixel footprints).
 */
export const lineWgsl = /* wgsl */ `
struct Cam {
  viewProj: mat4x4f,
  eye: vec4f,
  right: vec4f,
  up: vec4f,
  fwd: vec4f,
  viewport: vec4f,
}
struct Sec { hdr: vec4f, first: array<vec4f, 8>, second: array<vec4f, 8> }
// width px, mode (0: colour with coverage, 1: id where coverage >= 0.5), depth slack in footprints, unused
struct LP { width: f32, mode: f32, slack: f32, pad: f32, colour: vec4f }
@group(0) @binding(0) var<uniform> cam: Cam;
@group(0) @binding(1) var<storage, read> XF: array<mat4x4f>;
@group(0) @binding(2) var<storage, read> SEG: array<vec4f>; // per segment: (p0, part bits), (p1, edge id + 1 bits)
@group(0) @binding(3) var g0: texture_2d<f32>;
@group(0) @binding(4) var<uniform> SEC: Sec;
@group(0) @binding(5) var<uniform> lp: LP;

fn holdsH(h: vec4f, p: vec3f) -> bool { return dot(h.xyz, p) - h.w > SEC.hdr.y; }
fn removedW(p: vec3f) -> bool {
  let n = u32(SEC.hdr.x);
  for (var i = 0u; i < min(n, 8u); i++) {
    if (holdsH(SEC.first[i], p) && holdsH(SEC.second[i], p)) { return true; }
  }
  return false;
}

struct LOut {
  @builtin(position) pos: vec4f,
  @location(0) world: vec3f,
  @interpolate(linear) @location(1) across: f32,
  @interpolate(flat) @location(2) id: u32,
}
@vertex fn vsL(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> LOut {
  let a = SEG[ii * 2u];
  let b = SEG[ii * 2u + 1u];
  let M = XF[2u * bitcast<u32>(a.w)];
  let wa = (M * vec4f(a.xyz, 1.0)).xyz;
  let wb = (M * vec4f(b.xyz, 1.0)).xyz;
  let ca = cam.viewProj * vec4f(wa, 1.0);
  let cb = cam.viewProj * vec4f(wb, 1.0);
  let vp = cam.viewport.xy;
  let sa = ca.xy / ca.w * 0.5 * vp;
  let sb = cb.xy / cb.w * 0.5 * vp;
  var dir = sb - sa;
  let len = length(dir);
  dir = select(vec2f(1.0, 0.0), dir / len, len > 1.0e-6);
  let nrm = vec2f(-dir.y, dir.x);
  let half = 0.5 * lp.width + 1.0;
  // corners: (end, side)
  let ends = array<f32, 6>(0.0, 1.0, 1.0, 0.0, 1.0, 0.0);
  let sides = array<f32, 6>(-1.0, -1.0, 1.0, -1.0, 1.0, 1.0);
  let k = ends[vi];
  let sd = sides[vi];
  let c = select(ca, cb, k > 0.5);
  let offPx = nrm * sd * half + dir * (k * 2.0 - 1.0) * 0.5;
  var out: LOut;
  out.pos = vec4f(c.xy + offPx / (0.5 * vp) * c.w, c.z, c.w);
  out.world = select(wa, wb, k > 0.5);
  out.across = sd * half;
  out.id = bitcast<u32>(b.w);
  return out;
}
fn visible(in: LOut) -> f32 {
  if (removedW(in.world)) { return -1.0; }
  let c = vec2i(in.pos.xy);
  let dim = vec2i(textureDimensions(g0));
  let tl = length(in.world - cam.eye.xyz);
  var tmax = 0.0;
  var anyHit = false;
  for (var dy = -1; dy <= 1; dy++) {
    for (var dx = -1; dx <= 1; dx++) {
      let q = clamp(c + vec2i(dx, dy), vec2i(0), dim - 1);
      let t = textureLoad(g0, q, 0).x;
      if (t > 0.0) { anyHit = true; tmax = max(tmax, t); }
    }
  }
  if (!anyHit) { return 1.0; }
  let fp = tl * 2.0 * cam.up.w / cam.viewport.y;
  if (tl > tmax + lp.slack * fp) { return -1.0; }
  return clamp(0.5 * lp.width + 0.5 - abs(in.across), 0.0, 1.0);
}
@fragment fn fsL(in: LOut) -> @location(0) vec4f {
  let cov = visible(in);
  if (cov <= 0.0) { discard; }
  return vec4f(lp.colour.rgb, cov);
}
@fragment fn fsLid(in: LOut) -> @location(0) u32 {
  let cov = visible(in);
  if (cov < 0.5) { discard; }
  return in.id;
}
`;

/**
 * The tile binning passes (D37, E4's method moved to the GPU, as G2 ruling 14 requires): per camera, `binFaces`
 * projects each analytic face's world box (the part-space box of words 26 to 31 through its part's model matrix) to
 * the screen and appends the face to every 16 px tile its rectangle (1 px margin) covers, with the view depth of the
 * box's nearest corner as its key; a box reaching behind the eye covers every tile. `binSort` then sorts each tile's
 * list by key (insertion sort, at most the capacity). A tile whose count passes the capacity keeps its count, and
 * `fsT` walks the hierarchy there. The counts are cleared on the host (`clearBuffer`) before each binning.
 */
export const tileWgsl = /* wgsl */ `
struct Cam {
  viewProj: mat4x4f,
  eye: vec4f,
  right: vec4f,
  up: vec4f,
  fwd: vec4f,
  viewport: vec4f,
}
@group(0) @binding(0) var<uniform> cam: Cam;
@group(0) @binding(1) var<storage, read> W: array<u32>;
@group(0) @binding(2) var<storage, read> XF: array<mat4x4f>;
@group(0) @binding(3) var<storage, read_write> TL: array<atomic<u32>>;
const TILE: f32 = 16.0;
fn lf(i: u32) -> f32 { return bitcast<f32>(W[i]); }
fn lv3(i: u32) -> vec3f { return vec3f(lf(i), lf(i + 1u), lf(i + 2u)); }

@compute @workgroup_size(64) fn binFaces(@builtin(global_invocation_id) id: vec3u) {
  let g = id.x;
  if (g >= W[1]) { return; }
  let b = W[2] + g * 32u;
  if (W[b] > 4u) { return; }
  let M = XF[2u * W[b + 5u]];
  let mn = lv3(b + 26u);
  let mx = lv3(b + 29u);
  let tilesX = atomicLoad(&TL[0]);
  let tilesY = atomicLoad(&TL[1]);
  let capacity = atomicLoad(&TL[2]);
  let tiles = tilesX * tilesY;
  var lo = vec2f(3.0e38);
  var hi = vec2f(-3.0e38);
  var key = 3.0e38;
  var behind = false;
  for (var c = 0u; c < 8u; c++) {
    let fr = vec3f(f32(c & 1u), f32((c >> 1u) & 1u), f32((c >> 2u) & 1u));
    let p = (M * vec4f(mix(mn, mx, fr), 1.0)).xyz;
    key = min(key, dot(p - cam.eye.xyz, cam.fwd.xyz));
    let clip = cam.viewProj * vec4f(p, 1.0);
    if (clip.w <= 1.0e-6) { behind = true; continue; }
    let ndc = clip.xy / clip.w;
    let px = vec2f((ndc.x * 0.5 + 0.5) * cam.viewport.x, (0.5 - ndc.y * 0.5) * cam.viewport.y);
    lo = min(lo, px);
    hi = max(hi, px);
  }
  var t0 = vec2u(0u);
  var t1 = vec2u(tilesX - 1u, tilesY - 1u);
  if (!behind) {
    if (hi.x < -1.0 || hi.y < -1.0 || lo.x > cam.viewport.x + 1.0 || lo.y > cam.viewport.y + 1.0) { return; }
    t0 = vec2u(clamp(floor((lo - vec2f(1.0)) / TILE), vec2f(0.0), vec2f(f32(tilesX - 1u), f32(tilesY - 1u))));
    t1 = vec2u(clamp(floor((hi + vec2f(1.0)) / TILE), vec2f(0.0), vec2f(f32(tilesX - 1u), f32(tilesY - 1u))));
  }
  let keyBits = bitcast<u32>(max(key, 0.0));
  for (var ty = t0.y; ty <= t1.y; ty++) {
    for (var tx = t0.x; tx <= t1.x; tx++) {
      let tile = ty * tilesX + tx;
      let k = atomicAdd(&TL[4u + tile], 1u);
      if (k < capacity) {
        atomicStore(&TL[4u + tiles + tile * capacity + k], g);
        atomicStore(&TL[4u + tiles + tiles * capacity + tile * capacity + k], keyBits);
      }
    }
  }
}

@compute @workgroup_size(64) fn binSort(@builtin(global_invocation_id) id: vec3u) {
  let tilesX = atomicLoad(&TL[0]);
  let tiles = tilesX * atomicLoad(&TL[1]);
  let capacity = atomicLoad(&TL[2]);
  let tile = id.x;
  if (tile >= tiles) { return; }
  let count = atomicLoad(&TL[4u + tile]);
  if (count > capacity) { return; }
  let entries = 4u + tiles + tile * capacity;
  let keys = 4u + tiles + tiles * capacity + tile * capacity;
  // keys are non-negative f32 bits, so their u32 order is their numeric order; ties by face index, as the
  // unpruned walk inserts them
  for (var i = 1u; i < count; i++) {
    let key = atomicLoad(&TL[keys + i]);
    let g = atomicLoad(&TL[entries + i]);
    var j = i;
    for (; j > 0u; j--) {
      let other = atomicLoad(&TL[keys + j - 1u]);
      let otherG = atomicLoad(&TL[entries + j - 1u]);
      if (other < key || (other == key && otherG < g)) { break; }
      atomicStore(&TL[keys + j], other);
      atomicStore(&TL[entries + j], otherG);
    }
    atomicStore(&TL[keys + j], key);
    atomicStore(&TL[entries + j], g);
  }
}
`;

/**
 * The `atan2` probe (H7): the driver's builtin `atan2` and the programs' own `atan2r` on the quadrant edges, so a
 * results file shows whether the driver's builtin would have been safe.
 */
export const atan2ProbeWgsl = /* wgsl */ `
const PI: f32 = 3.14159265;
fn atan2r(y: f32, x: f32) -> f32 {
  if (x > 0.0) { return atan(y / x); }
  if (x < 0.0) { return select(atan(y / x) - PI, atan(y / x) + PI, y >= 0.0); }
  if (y > 0.0) { return 0.5 * PI; }
  if (y < 0.0) { return -0.5 * PI; }
  return 0.0;
}
@group(0) @binding(0) var<storage, read> inputs: array<vec2f>;
@group(0) @binding(1) var<storage, read_write> outputs: array<vec2f>;
@compute @workgroup_size(1) fn probe(@builtin(global_invocation_id) id: vec3u) {
  let v = inputs[id.x];
  outputs[id.x] = vec2f(atan2(v.x, v.y), atan2r(v.x, v.y));
}
`;
