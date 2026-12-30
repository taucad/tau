import Fields
import Mesh
/-!
Bounds of a formula over a small box, together with how it slopes there: a plane that it stays close to. A surface is nearly flat
in a small box, so this says far more about it than two numbers do. `core/src/claims/slopes.rs` does the same steps.
-/
namespace Geo
open Lean Grind
attribute [local instance] Ring.intCast
variable {K : Type}

/-- The value lies in `range`. Times 2^32 it is also `n` times the way from the middle of the box, and something within `rest`. -/
structure Sloped where
  range : I
  n : P
  rest : I
deriving Repr, Inhabited
/-- The middle of a box, how far it goes each way, and what rounding a slope can cost in it. -/
structure Middle where
  at' : P
  wide : P
  spare : Int
deriving Repr, Inhabited
def dotK [Number K] (n : P) (o : V K) : K := (n.x : K) * o.x + (n.y : K) * o.y + (n.z : K) * o.z
/-- `o` is the way from the middle, in parts. -/
def Middle.holds [Number K] (m : Middle) (o : V K) : Prop :=
  (-(m.wide.x : K) ≤ o.x ∧ o.x ≤ m.wide.x) ∧ (-(m.wide.y : K) ≤ o.y ∧ o.y ≤ m.wide.y) ∧ (-(m.wide.z : K) ≤ o.z ∧ o.z ≤ m.wide.z)
def Sloped.holds [Number K] (s : Sloped) (o : V K) (x : K) : Prop :=
  s.range.holds x ∧ (s.rest.lo : K) * (one : K) ≤ x * (one : K) * (one : K) - dotK s.n o ∧ x * (one : K) * (one : K) - dotK s.n o ≤ (s.rest.hi : K) * (one : K)

def size (n : Int) : Int := max n (-n)
def I.middle (a : I) : Int := (a.lo + a.hi) / 2
def level (r : I) : Sloped := ⟨r, ⟨0, 0, 0⟩, r⟩
def Middle.new (b : Box) : Middle :=
  let p : P := ⟨(b.at 0).middle, (b.at 1).middle, (b.at 2).middle⟩
  let w (i : Nat) (q : Int) : Int := max ((b.at i).hi - q) (q - (b.at i).lo)
  let w : P := ⟨w 0 p.x, w 1 p.y, w 2 p.z⟩
  ⟨p, w, (w.x + w.y + w.z) / one + 1⟩
def Middle.far (m : Middle) (n : P) : Int := ((size n.x) * m.wide.x + (size n.y) * m.wide.y + (size n.z) * m.wide.z) / one + 1
def least2 (k : Int) (r : I) : Int := min (k * r.lo) (k * r.hi)
def most2 (k : Int) (r : I) : Int := max (k * r.lo) (k * r.hi)
/-- `k` times the one and `l` times the other, and something within `rest`. -/
def Middle.mix (m : Middle) (range : I) (k : Int) (a : Sloped) (l : Int) (b : Sloped) (rest : I) : Option Sloped :=
  let lo := (least2 k a.rest + least2 l b.rest) / one + rest.lo - m.spare
  let hi := up (most2 k a.rest + most2 l b.rest) one + rest.hi + m.spare
  let n : P := ⟨(k * a.n.x + l * b.n.x) / one, (k * a.n.y + l * b.n.y) / one, (k * a.n.z + l * b.n.z) / one⟩
  if (size n.x) ≤ most62 ∧ (size n.y) ≤ most62 ∧ (size n.z) ≤ most62 then
    match fit ⟨lo, hi⟩ with
    | none => some (level range)
    | some rest => (fit ⟨max (rest.lo - m.far n) range.lo, min (rest.hi + m.far n) range.hi⟩).map fun r => ⟨r, n, rest⟩
  else some (level range)

section
variable [Number K]
theorem fit_holds' {i j : I} (d : fit i = some j) {x : K} (h : i.holds x) : j.holds x := by rw [← fit_some d]; exact h
theorem level_holds {r : I} {x : K} (o : V K) (h : r.holds x) : (level r).holds o x := by
  have s := one_cast_pos (K := K)
  have a := times_le (show 0 ≤ (one : K) by grind) h.1; have b := times_le (show 0 ≤ (one : K) by grind) h.2
  refine ⟨h, ?_, ?_⟩ <;> simp only [level, dotK, cast_zero] <;> grind
theorem least2_le (k : Int) {r : I} {z t : K} (a : (r.lo : K) * t ≤ z) (b : z ≤ (r.hi : K) * t) (ht : 0 ≤ t) :
    (least2 k r : K) * t ≤ (k : K) * z ∧ (k : K) * z ≤ (most2 k r : K) * t := by
  have m := cast_min (K := K) (k * r.lo) (k * r.hi); have n := cast_max (K := K) (k * r.lo) (k * r.hi)
  have m1 := times_le ht m.1; have m2 := times_le ht m.2; have n1 := times_le ht n.1; have n2 := times_le ht n.2
  rw [cast_mul] at m1 m2 n1 n2
  constructor
  · have := line_low (y := (k : K)) a b (m := (least2 k r : K) * t) (by unfold least2; grind) (by unfold least2; grind); grind
  · have := line_high (y := (k : K)) a b (m := (most2 k r : K) * t) (by unfold most2; grind) (by unfold most2; grind); grind
theorem abs_cast (n : Int) : (n : K) ≤ (((size n) : Int) : K) ∧ -(n : K) ≤ (((size n) : Int) : K) := by
  have a := cast_le (K := K) (show n ≤ size n by unfold size; omega); have b := cast_le (K := K) (show -n ≤ size n by unfold size; omega)
  rw [cast_neg] at b; exact ⟨a, b⟩
theorem far_side (n w : Int) (o : K) (h : -(w : K) ≤ o ∧ o ≤ w) : -(((size n) * w : Int) : K) ≤ (n : K) * o ∧ (n : K) * o ≤ (((size n) * w : Int) : K) := by
  have a := abs_cast (K := K) n; have p : (0 : K) ≤ (((size n) : Int) : K) := by grind
  have w0 : (0 : K) ≤ w := by grind
  rw [cast_mul]
  have x := line_low h.1 h.2 (y := (n : K)) (m := -((((size n) : Int) : K) * w)) (by have := times_le w0 a.1; grind) (by have := times_le w0 a.2; grind)
  have y := line_high h.1 h.2 (y := (n : K)) (m := ((((size n) : Int) : K) * w)) (by have := times_le w0 a.2; grind) (by have := times_le w0 a.1; grind)
  grind
theorem far_holds' (m : Middle) (n : P) {o : V K} (h : m.holds o) : -((m.far n : Int) : K) * (one : K) ≤ dotK n o ∧ dotK n o ≤ ((m.far n : Int) : K) * (one : K) := by
  have x := far_side n.x m.wide.x o.x h.1; have y := far_side n.y m.wide.y o.y h.2.1; have z := far_side n.z m.wide.z o.z h.2.2
  have k : (size n.x) * m.wide.x + (size n.y) * m.wide.y + (size n.z) * m.wide.z ≤ m.far n * one := by
    have := Int.lt_ediv_add_one_mul_self ((size n.x) * m.wide.x + (size n.y) * m.wide.y + (size n.z) * m.wide.z) (show 0 < one by decide)
    unfold Middle.far; omega
  have k := cast_le (K := K) k; rw [cast_mul, cast_add, cast_add] at k
  unfold dotK; grind
/-- Rounding a slope down costs less than one part of it. -/
theorem round_part (a w : Int) (o : K) (h : -(w : K) ≤ o ∧ o ≤ w) :
    -(w : K) * (one : K) ≤ (a : K) * o - ((a / one : Int) : K) * (one : K) * o ∧ (a : K) * o - ((a / one : Int) : K) * (one : K) * o ≤ (w : K) * (one : K) := by
  have d := down_le (K := K) a (show 0 < one by decide)
  have e := cast_le (K := K) (show a ≤ a / one * one + one by have := Int.lt_ediv_add_one_mul_self a (show 0 < one by decide); rw [Int.add_mul] at this; omega)
  rw [cast_add, cast_mul] at e
  have w0 : (0 : K) ≤ w := by grind
  generalize ((a / one : Int) : K) = q at *
  have p : 0 ≤ (a : K) - q * (one : K) := by grind
  have a1 := times_le p h.1; have a2 := times_le p h.2
  have b1 := times_le w0 (show (a : K) - q * (one : K) ≤ (one : K) by grind)
  constructor <;> grind
/-- The spare covers what rounding costs. -/
def Middle.good (m : Middle) : Prop := m.wide.x + m.wide.y + m.wide.z ≤ m.spare * one
theorem mix_holds {m : Middle} (g : m.good) {o : V K} (hm : m.holds o) {range : I} {k l : Int} {a b : Sloped} {rest : I} {r : Sloped}
    (d : m.mix range k a l b rest = some r) {x y v : K} (ha : a.holds o x) (hb : b.holds o y) (hv : range.holds v)
    (h1 : (rest.lo : K) * (one : K) ≤ v * (one : K) * (one : K) - (k : K) * (x * (one : K)) - (l : K) * (y * (one : K)))
    (h2 : v * (one : K) * (one : K) - (k : K) * (x * (one : K)) - (l : K) * (y * (one : K)) ≤ (rest.hi : K) * (one : K)) : r.holds o v := by
  have s := one_cast_pos (K := K)
  have s0 : 0 ≤ (one : K) := by grind
  simp only [Middle.mix] at d; split at d
  · split at d
    · cases d; exact level_holds o hv
    · rename_i rest' hr
      simp only [Option.map_eq_some_iff] at d; obtain ⟨r', hr', d⟩ := d; subst d
      have er := fit_some hr; subst er; have er := fit_some hr'; subst er
      generalize en : (⟨(k * a.n.x + l * b.n.x) / one, (k * a.n.y + l * b.n.y) / one, (k * a.n.z + l * b.n.z) / one⟩ : P) = n at *
      have p1 := least2_le k ha.2.1 ha.2.2 s0; have p2 := least2_le l hb.2.1 hb.2.2 s0
      have lo := down_le (K := K) (least2 k a.rest + least2 l b.rest) (show 0 < one by decide)
      have hi := le_up (K := K) (most2 k a.rest + most2 l b.rest) (show 0 < one by decide)
      rw [cast_add] at lo hi
      have rx := round_part (k * a.n.x + l * b.n.x) m.wide.x o.x hm.1
      have ry := round_part (k * a.n.y + l * b.n.y) m.wide.y o.y hm.2.1
      have rz := round_part (k * a.n.z + l * b.n.z) m.wide.z o.z hm.2.2
      have g := cast_le (K := K) g; rw [cast_mul, cast_add, cast_add] at g
      rw [cast_add, cast_mul, cast_mul] at rx ry rz
      have nx : ((k * a.n.x + l * b.n.x) / one : Int) = n.x := by rw [← en]
      have ny : ((k * a.n.y + l * b.n.y) / one : Int) = n.y := by rw [← en]
      have nz : ((k * a.n.z + l * b.n.z) / one : Int) = n.z := by rw [← en]
      rw [nx] at rx; rw [ny] at ry; rw [nz] at rz
      have f := far_holds' m n hm
      -- everything once more times 2^32
      have key : ((((least2 k a.rest + least2 l b.rest) / one + rest.lo - m.spare : Int) : K)) * (one : K) ≤ v * (one : K) * (one : K) - dotK n o ∧
          v * (one : K) * (one : K) - dotK n o ≤ (((up (most2 k a.rest + most2 l b.rest) one + rest.hi + m.spare : Int) : K)) * (one : K) := by
        have l1 := times_le s0 lo; have l2 := times_le s0 hi; have l3 := times_le s0 h1; have l4 := times_le s0 h2; have l5 := times_le s0 g
        simp only [cast_add, cast_sub]
        generalize (((least2 k a.rest + least2 l b.rest) / one : Int) : K) = L at *
        generalize ((up (most2 k a.rest + most2 l b.rest) one : Int) : K) = U at *
        generalize (least2 k a.rest : K) = L1 at *; generalize (least2 l b.rest : K) = L2 at *
        generalize (most2 k a.rest : K) = U1 at *; generalize (most2 l b.rest : K) = U2 at *
        unfold dotK at *
        constructor
        · apply le_of_mul s; grind
        · apply le_of_mul s; grind
      have c1 := cast_max (K := K)
      refine ⟨⟨?_, ?_⟩, key⟩
      · simp only
        rcases Int.le_total ((least2 k a.rest + least2 l b.rest) / one + rest.lo - m.spare - m.far n) range.lo with q | q
        · rw [Int.max_eq_right q]; exact hv.1
        · rw [Int.max_eq_left q]; apply le_of_mul s; rw [cast_sub]; grind
      · simp only
        rcases Int.le_total (up (most2 k a.rest + most2 l b.rest) one + rest.hi + m.spare + m.far n) range.hi with q | q
        · rw [Int.min_eq_left q]; apply le_of_mul s; rw [cast_add]; grind
        · rw [Int.min_eq_right q]; exact hv.2
  · cases d; exact level_holds o hv
end

/-! ## The steps -/
def shift (r : I) (s : Int) : I := ⟨r.lo - s, r.hi - s⟩
def Middle.only (m : Middle) (range : I) (k : Int) (a : Sloped) (rest : I) : Option Sloped := m.mix range k a 0 a rest
/-- Each less its middle: what is left of the product is small. -/
def Middle.mul (m : Middle) (range : I) (a b : Sloped) : Option Sloped :=
  let s := a.range.middle; let t := b.range.middle
  (fit (mulB (shift a.range s) (shift b.range t))).bind fun q => m.mix range t a s b ⟨q.lo - up (s * t) one, q.hi - s * t / one⟩
def Middle.square (m : Middle) (range : I) (a : Sloped) : Option Sloped :=
  let s := a.range.middle
  (fit (squareB (shift a.range s))).bind fun q => m.mix range s a s a ⟨q.lo - up (s * s) one, q.hi - s * s / one⟩
/-- A root is hollow: least at an end, and under each line that touches it. -/
def Middle.sqrt (m : Middle) (range : I) (a : Sloped) : Option Sloped :=
  if range.lo ≤ 0 then some (level range) else
  let k := one * one / (range.lo + range.hi)
  if 0 < k ∧ k < 9223372036854775808 then
    m.only range k a ⟨min (range.lo - up (k * a.range.lo) one) (range.hi - 1 - up (k * a.range.hi) one), up (one * one) (4 * k)⟩
  else some (level range)
/-- One divided by what is above zero. -/
def Middle.under (m : Middle) (range : I) (a : Sloped) : Option Sloped :=
  let lo := a.range.lo; let hi := a.range.hi
  let k := one * one * one / (lo * hi)
  if 0 < k ∧ k < 1152921504606846976 then
    let at' (y : Int) : Int := up (one * one) y + up (k * y) one
    m.only range (-k) a ⟨(4 * one * k).toNat.sqrt, max (at' lo) (at' hi)⟩
  else some (level range)
def Middle.neg (m : Middle) (a : Sloped) : Option Sloped := m.only (negB a.range) (-one) a ⟨0, 0⟩
def Middle.above (m : Middle) (range : I) (a b : Sloped) : Option Sloped :=
  ((divB (exactly one) b.range).bind fit).bind fun u => (m.under u b).bind fun w => m.mul range a w
def Middle.div (m : Middle) (range : I) (a b : Sloped) : Option Sloped :=
  if 0 < b.range.lo then m.above range a b else (m.neg a).bind fun x => (m.neg b).bind fun y => m.above range x y

section
variable [Number K]
theorem shift_holds {r : I} {x : K} (s : Int) (h : r.holds x) : (shift r s).holds (x - (s : K) / (one : K)) := by
  have o := one_cast_pos (K := K)
  have e : (x - (s : K) / (one : K)) * (one : K) = x * (one : K) - (s : K) := by grind
  constructor <;> simp only [shift, cast_sub] <;> rw [e]
  · have := h.1; grind
  · have := h.2; grind
/-- `st` as it is taken off, rounded each way. -/
theorem taken_off (s t : Int) {lo hi : Int} {z : K} (h1 : (lo : K) * (one : K) ≤ z) (h2 : z ≤ (hi : K) * (one : K)) :
    ((lo - up (s * t) one : Int) : K) * (one : K) ≤ z - (s : K) * (t : K) ∧ z - (s : K) * (t : K) ≤ ((hi - s * t / one : Int) : K) * (one : K) := by
  have d := down_le (K := K) (s * t) (show 0 < one by decide); have u := le_up (K := K) (s * t) (show 0 < one by decide)
  rw [cast_mul] at d u; rw [cast_sub, cast_sub]; constructor <;> grind
/-- A line between two ends is nowhere lower than the lower of them. -/
theorem chord_low {p q w c d l : K} (h1 : p ≤ w) (h2 : w ≤ q) (a : l ≤ c * p + d) (b : l ≤ c * q + d) : l ≤ c * w + d := by
  have := line_low h1 h2 (y := c) (m := l - d) (by grind) (by grind); grind
theorem chord_high {p q w c d l : K} (h1 : p ≤ w) (h2 : w ≤ q) (a : c * p + d ≤ l) (b : c * q + d ≤ l) : c * w + d ≤ l := by
  have := line_high h1 h2 (y := c) (m := l - d) (by grind) (by grind); grind
/-- `w` is a root: `w w = a t`, with `a` between `l` and `h`, which have the roots `p` and `q`. -/
theorem root_line {w a l h p q k t : K} (t0 : 0 < t) (k0 : 0 < k) (p0 : 0 ≤ p) (w0 : 0 ≤ w) (q0 : 0 ≤ q) (ew : w * w = a * t) (ep : p * p = l * t) (eq : q * q = h * t)
    (h1 : l ≤ a) (h2 : a ≤ h) {low up' : K} (a1 : low * t ≤ p * t - k * l) (a2 : low * t ≤ q * t - k * h) (u : t * t ≤ up' * (4 * k)) :
    low * t ≤ w * t - k * a ∧ w * t - k * a ≤ up' * t := by
  have pw : p ≤ w := le_of_sq_le w0 (by rw [ew, ep]; exact times_le (by grind) h1)
  have wq : w ≤ q := le_of_sq_le q0 (by rw [ew, eq]; exact times_le (by grind) h2)
  have c := chord_low pw wq (c := t * t - k * (p + q)) (d := k * p * q) (l := low * t * t)
    (by have := times_le (show 0 ≤ t by grind) a1; have e : (t * t - k * (p + q)) * p + k * p * q = p * t * t - k * (p * p) := by grind
        rw [e, ep]; grind)
    (by have := times_le (show 0 ≤ t by grind) a2; have e : (t * t - k * (p + q)) * q + k * p * q = q * t * t - k * (q * q) := by grind
        rw [e, eq]; grind)
  have n := times_nonneg (show 0 ≤ k by grind) (times_nonneg (show 0 ≤ w - p by grind) (show 0 ≤ q - w by grind))
  have sq := square_nonneg (2 * k * w - t * t)
  have u' := times_le (show 0 ≤ t * t by have := times_pos t0 t0; grind) u
  have k1 : k * (w * w) = k * (a * t) := by rw [ew]
  have k2 : k * k * (w * w) = k * k * (a * t) := by rw [ew]
  constructor
  · apply le_of_mul t0
    have e : k * ((w - p) * (q - w)) = ((p + q) * k) * w - k * (w * w) - k * p * q := by grind
    rw [e, k1] at n; grind
  · apply le_of_mul (times_pos t0 (show 0 < 4 * k by grind))
    have e : (2 * k * w - t * t) * (2 * k * w - t * t) = 4 * (k * k * (w * w)) - 4 * k * w * t * t + t * t * (t * t) := by grind
    rw [e, k2] at sq; grind
/-- `w` is one divided by `b`, which is between `l` and `h`: `w b = t t`, all of it in parts. -/
theorem under_line {w b l h k t : K} (t0 : 0 < t) (k0 : 0 < k) (l0 : 0 < l) (w0 : 0 < w) (ew : w * b = t * t) (h1 : l ≤ b) (h2 : b ≤ h)
    {low c1 c2 d1 d2 up' : K} (z : 0 ≤ low) (a : low * low ≤ 4 * t * k) (e1 : t * t ≤ c1 * l) (e2 : t * t ≤ c2 * h) (f1 : k * l ≤ d1 * t) (f2 : k * h ≤ d2 * t)
    (u1 : c1 + d1 ≤ up') (u2 : c2 + d2 ≤ up') : low * t ≤ w * t + k * b ∧ w * t + k * b ≤ up' * t := by
  have b0 : 0 < b := by grind
  have h0 : 0 < h := by grind
  constructor
  · apply le_of_sq_le (by have := times_pos w0 t0; have := times_pos k0 b0; grind)
    have sq := square_nonneg (w * t - k * b)
    have tt := times_le (show 0 ≤ t * t by have := times_pos t0 t0; grind) a
    have e : (w * t + k * b) * (w * t + k * b) = (w * t - k * b) * (w * t - k * b) + 4 * t * k * (w * b) := by grind
    rw [e, ew]; grind
  · -- between the ends it is under the straight line
    have n := times_nonneg (show 0 ≤ b - l by grind) (show 0 ≤ h - b by grind)
    have lh := times_pos l0 h0
    have lt := times_pos lh b0
    have w1 : w * (l * h) ≤ t * t * (l + h - b) := by
      apply le_of_mul b0
      have e : w * (l * h) * b = w * b * (l * h) := by grind
      rw [e, ew]; have := times_nonneg (show 0 ≤ t * t by have := times_pos t0 t0; grind) n; grind
    have q := chord_high h1 h2 (c := k * (l * h) - t * t * t) (d := t * t * t * (l + h)) (l := up' * t * (l * h))
      (by have a1 := times_le (show 0 ≤ t * h by have := times_pos t0 h0; grind) e1; have a2 := times_le (show 0 ≤ l * h by grind) f1
          have a3 := times_le (show 0 ≤ t * (l * h) by have := times_pos t0 lh; grind) u1; grind)
      (by have a1 := times_le (show 0 ≤ t * l by have := times_pos t0 l0; grind) e2; have a2 := times_le (show 0 ≤ l * h by grind) f2
          have a3 := times_le (show 0 ≤ t * (l * h) by have := times_pos t0 lh; grind) u2; grind)
    have w2 := times_le (show 0 ≤ t by grind) w1
    apply le_of_mul lh; grind
/-- The lesser or the greater of two, by the share `k` of the one and the rest of the other. Any share is right. -/
theorem greater_share {a b c l h k t u : K} (t0 : 0 < t) (k0 : 0 ≤ k) (k1 : k ≤ t) (h1 : l ≤ a - b) (h2 : a - b ≤ h) (u0 : 0 ≤ u)
    (a1 : -k * l ≤ u * t) (a2 : (t - k) * h ≤ u * t) (e : (c = a ∧ b ≤ a) ∨ (c = b ∧ a ≤ b)) :
    0 ≤ c * t - k * a - (t - k) * b ∧ c * t - k * a - (t - k) * b ≤ u * t := by
  have p := times_nonneg k0 (show 0 ≤ a - b - l by grind); have q := times_nonneg (show 0 ≤ t - k by grind) (show 0 ≤ h - (a - b) by grind)
  rcases e with ⟨e, o⟩ | ⟨e, o⟩ <;> subst e
  · have := times_nonneg (show 0 ≤ t - k by grind) (show 0 ≤ c - b by grind); constructor <;> grind
  · have := times_nonneg k0 (show 0 ≤ c - a by grind); constructor <;> grind
theorem neg_range {m : Middle} {b v : Sloped} (d : m.neg b = some v) (n : b.range.hi < 0) : 0 < v.range.lo := by
  simp only [Middle.neg, Middle.only, Middle.mix] at d; split at d
  · split at d
    · cases d; simp only [level, negB]; omega
    · simp only [Option.map_eq_some_iff] at d; obtain ⟨r, dr, d⟩ := d; have := fit_some dr; subst this; subst d; simp only [negB]; omega
  · cases d; simp only [level, negB]; omega
variable {m : Middle} (g : m.good) {o : V K} (hm : m.holds o)
include g hm
theorem mul_holds {range : I} {a b r : Sloped} (d : m.mul range a b = some r) {x y : K} (ha : a.holds o x) (hb : b.holds o y)
    (hv : range.holds (x * y)) : r.holds o (x * y) := by
  have s := one_cast_pos (K := K)
  simp only [Middle.mul, Option.bind_eq_some_iff] at d; obtain ⟨q, hq, d⟩ := d
  have q' := fit_holds' hq (mulB_holds (shift_holds a.range.middle ha.1) (shift_holds b.range.middle hb.1))
  generalize a.range.middle = c at *; generalize b.range.middle = t at *
  have e : (x - (c : K) / (one : K)) * (y - (t : K) / (one : K)) * (one : K) * (one : K) = (x * (one : K) - c) * (y * (one : K) - t) := by grind
  have k := taken_off c t (times_le (show 0 ≤ (one : K) by grind) q'.1) (times_le (show 0 ≤ (one : K) by grind) q'.2)
  rw [e] at k
  exact mix_holds g hm d ha hb hv (by grind) (by grind)
theorem square_holds {range : I} {a r : Sloped} (d : m.square range a = some r) {x : K} (ha : a.holds o x)
    (hv : range.holds (x * x)) : r.holds o (x * x) := by
  have s := one_cast_pos (K := K)
  simp only [Middle.square, Option.bind_eq_some_iff] at d; obtain ⟨q, hq, d⟩ := d
  have q' := fit_holds' hq (squareB_holds (shift_holds a.range.middle ha.1))
  generalize a.range.middle = c at *
  have e : (x - (c : K) / (one : K)) * (x - (c : K) / (one : K)) * (one : K) * (one : K) = (x * (one : K) - c) * (x * (one : K) - c) := by grind
  have k := taken_off c c (times_le (show 0 ≤ (one : K) by grind) q'.1) (times_le (show 0 ≤ (one : K) by grind) q'.2)
  rw [e] at k
  exact mix_holds g hm d ha ha hv (by grind) (by grind)
theorem only_holds {range : I} {k : Int} {a : Sloped} {rest : I} {r : Sloped} (d : m.only range k a rest = some r) {x v : K}
    (ha : a.holds o x) (hv : range.holds v) (h1 : (rest.lo : K) * (one : K) ≤ v * (one : K) * (one : K) - (k : K) * (x * (one : K)))
    (h2 : v * (one : K) * (one : K) - (k : K) * (x * (one : K)) ≤ (rest.hi : K) * (one : K)) : r.holds o v :=
  mix_holds g hm d ha ha hv (by rw [cast_zero]; grind) (by rw [cast_zero]; grind)
theorem neg_holds {a r : Sloped} (d : m.neg a = some r) {x : K} (ha : a.holds o x) : r.holds o (-x) :=
  only_holds g hm d ha (negB_holds ha.1) (by rw [cast_neg]; simp only [cast_zero]; grind) (by rw [cast_neg]; simp only [cast_zero]; grind)
theorem sqrt_holds {range : I} {a r : Sloped} (dr : (sqrtB a.range).bind fit = some range) (d : m.sqrt range a = some r) {x : K} (ha : a.holds o x) :
    0 ≤ x ∧ r.holds o (Number.sqrt x) := by
  have s := one_cast_pos (K := K)
  simp only [Option.bind_eq_some_iff] at dr; obtain ⟨w, dw, dr⟩ := dr
  have order : a.range.lo ≤ a.range.hi := by
    have := cast_le (K := K) (show a.range.lo ≤ a.range.lo by omega)
    rcases Int.lt_or_le a.range.hi a.range.lo with q | q
    · have := cast_le (K := K) (show a.range.hi + 1 ≤ a.range.lo by omega); rw [cast_add, cast_one] at this
      have := OrderedRing.zero_lt_one (R := K); have := ha.1.1; have := ha.1.2; grind
    · exact q
  have hx := sqrtB_holds dw order ha.1
  have hr := fit_holds' dr hx.2
  refine ⟨hx.1, ?_⟩
  unfold Middle.sqrt at d; split at d
  · cases d; exact level_holds o hr
  rename_i pos
  simp only at d; split at d
  · rename_i kp; have k0 := cast_pos (K := K) kp.1
    generalize one * one / (range.lo + range.hi) = k at *
    have at1 : ∀ z : Int, ((z : K) / (one : K)) * (one : K) = (z : K) := by intro z; grind
    have lo0 : 0 ≤ a.range.lo := by unfold sqrtB at dw; split at dw; assumption; cases dw
    have ends : ∀ z : Int, 0 ≤ z → 0 ≤ (z : K) / (one : K) := fun z hz => by
      have := cast_le (K := K) hz; rw [cast_zero] at this; exact le_of_mul s (by rw [at1]; grind)
    have hp := sqrtB_holds dw order (x := (a.range.lo : K) / (one : K)) ⟨by rw [at1]; grind, by rw [at1]; exact cast_le order⟩
    have p2 := Number.sqrt_sq _ (ends _ lo0); have p0 := Number.sqrt_nonneg ((a.range.lo : K) / (one : K))
    have q2 := Number.sqrt_sq _ (ends a.range.hi (by omega)); have q0 := Number.sqrt_nonneg ((a.range.hi : K) / (one : K))
    have er : w = range := fit_some dr
    have hq : ((range.hi - 1 : Int) : K) ≤ Number.sqrt ((a.range.hi : K) / (one : K)) * (one : K) := by
      unfold sqrtB at dw; split at dw
      · cases dw; rw [← er]; simp only
        have n2 : ((a.range.hi * one).toNat : Int) = a.range.hi * one := Int.toNat_of_nonneg (Int.mul_nonneg (by omega) (by decide))
        have u : rootUp (a.range.hi * one).toNat - 1 ≤ ((a.range.hi * one).toNat.sqrt : Int) := by unfold rootUp; split <;> omega
        have v : ((a.range.hi * one).toNat.sqrt : Int) * ((a.range.hi * one).toNat.sqrt : Int) ≤ a.range.hi * one := by
          rw [← n2]; exact_mod_cast Nat.sqrt_le (a.range.hi * one).toNat
        have u := cast_le (K := K) u; have v := cast_le (K := K) v; rw [cast_mul, cast_mul] at v
        have := le_of_sq_le (a := (((a.range.hi * one).toNat.sqrt : Int) : K)) (b := Number.sqrt ((a.range.hi : K) / (one : K)) * (one : K))
          (times_nonneg q0 (by grind)) (by have := at1 a.range.hi; grind)
        grind
      · exact absurd lo0 (by assumption)
    have x2 := Number.sqrt_sq _ hx.1; have x0 := Number.sqrt_nonneg x
    have rp := hp.2.1; rw [er] at rp
    have z1 := at1 a.range.lo; have z2 := at1 a.range.hi
    generalize Number.sqrt ((a.range.lo : K) / (one : K)) = p at *; generalize Number.sqrt ((a.range.hi : K) / (one : K)) = q at *
    generalize Number.sqrt x = y at *
    have u1 := le_up (K := K) (k * a.range.lo) (show 0 < one by decide); have u2 := le_up (K := K) (k * a.range.hi) (show 0 < one by decide)
    rw [cast_mul] at u1 u2
    have mn := cast_min (K := K) (range.lo - up (k * a.range.lo) one) (range.hi - 1 - up (k * a.range.hi) one)
    have u3 := le_up (K := K) (one * one) (show 0 < 4 * k by omega)
    rw [cast_mul, cast_mul] at u3
    have four : ((4 : Int) : K) = 4 := by
      have : (4 : Int) = 1 + 1 + 1 + 1 := rfl
      rw [this, cast_add, cast_add, cast_add, cast_one]; grind
    rw [four] at u3
    have nn := fun {u v : K} (h : 0 ≤ u) (g : 0 ≤ v) => times_nonneg h g
    have k1 := times_le (show 0 ≤ (one : K) by grind) mn.1; have k2 := times_le (show 0 ≤ (one : K) by grind) mn.2
    have r1 := times_le (show 0 ≤ (one : K) by grind) rp; have r2 := times_le (show 0 ≤ (one : K) by grind) hq
    rw [cast_sub] at k1 k2
    have key := root_line (w := y * (one : K)) (a := x * (one : K)) (l := a.range.lo) (h := a.range.hi) (p := p * (one : K)) (q := q * (one : K)) (k := (k : K)) (t := (one : K))
      s k0 (nn p0 (by grind)) (nn x0 (by grind)) (nn q0 (by grind)) (by grind) (by grind) (by grind) ha.1.1 ha.1.2
      (low := ((min (range.lo - up (k * a.range.lo) one) (range.hi - 1 - up (k * a.range.hi) one) : Int) : K)) (up' := ((up (one * one) (4 * k) : Int) : K)) (by grind) (by grind) u3
    exact only_holds g hm d ha hr key.1 key.2
  · cases d; exact level_holds o hr
theorem under_holds {range : I} {a r : Sloped} (p : 0 < a.range.lo) (d : m.under range a = some r) {x : K} (ha : a.holds o x)
    (hr : range.holds (1 / x)) : r.holds o (1 / x) := by
  have s := one_cast_pos (K := K)
  have l0 := cast_pos (K := K) p
  have x0 : 0 < x := by
    by_cases q : 0 < x
    · exact q
    · have := times_le (show 0 ≤ (one : K) by grind) (show x ≤ 0 by grind); have := ha.1.1; grind
  have order : a.range.lo ≤ a.range.hi := by
    rcases Int.lt_or_le a.range.hi a.range.lo with q | q
    · have := cast_le (K := K) (show a.range.hi + 1 ≤ a.range.lo by omega); rw [cast_add, cast_one] at this
      have := OrderedRing.zero_lt_one (R := K); have := ha.1.1; have := ha.1.2; grind
    · exact q
  unfold Middle.under at d; simp only at d; split at d
  · rename_i kp; have k0 := cast_pos (K := K) kp.1
    generalize one * one * one / (a.range.lo * a.range.hi) = k at *
    have u1 := le_up (K := K) (one * one) p; have u2 := le_up (K := K) (one * one) (show 0 < a.range.hi by omega)
    have u3 := le_up (K := K) (k * a.range.lo) (show 0 < one by decide); have u4 := le_up (K := K) (k * a.range.hi) (show 0 < one by decide)
    rw [cast_mul] at u1 u2 u3 u4
    have mx := cast_max (K := K) (up (one * one) a.range.lo + up (k * a.range.lo) one) (up (one * one) a.range.hi + up (k * a.range.hi) one)
    rw [cast_add, cast_add] at mx
    have n1 : ((4 * one * k).toNat : Int) = 4 * one * k := Int.toNat_of_nonneg (Int.mul_nonneg (by decide) (by omega))
    have v : ((4 * one * k).toNat.sqrt : Int) * ((4 * one * k).toNat.sqrt : Int) ≤ 4 * one * k := by
      have := Nat.sqrt_le (4 * one * k).toNat; rw [← n1]; exact_mod_cast this
    have v := cast_le (K := K) v; rw [cast_mul, cast_mul, cast_mul] at v
    have z := cast_le (K := K) (show 0 ≤ ((4 * one * k).toNat.sqrt : Int) by omega); rw [cast_zero] at z
    have four : ((4 : Int) : K) = 4 := by
      have : (4 : Int) = 1 + 1 + 1 + 1 := rfl
      rw [this, cast_add, cast_add, cast_add, cast_one]; grind
    rw [four] at v
    have w0 : 0 < 1 / x := by
      by_cases q : 0 < 1 / x
      · exact q
      · have := times_le (show 0 ≤ x by grind) (show 1 / x ≤ 0 by grind); have : 1 / x * x = 1 := by grind
        have := OrderedRing.zero_lt_one (R := K); grind
    have key := under_line (w := 1 / x * (one : K)) (b := x * (one : K)) (k := (k : K)) (t := (one : K)) s k0 l0 (times_pos w0 s)
      (by have : x ≠ 0 := by grind
          grind) ha.1.1 ha.1.2 z v u1 u2 u3 u4 mx.1 mx.2
    exact only_holds g hm d ha hr (by rw [cast_neg]; have := key.1; grind) (by rw [cast_neg]; have := key.2; grind)
  · cases d; exact level_holds o hr
theorem above_holds' {range : I} {a b r : Sloped} (p : 0 < b.range.lo) (d : m.above range a b = some r) {x y : K} (ha : a.holds o x) (hb : b.holds o y)
    (hr : range.holds (x / y)) : r.holds o (x / y) := by
  simp only [Middle.above, Option.bind_eq_some_iff] at d; obtain ⟨u, ⟨q, dq, du⟩, w, dw, d⟩ := d
  have order : b.range.lo ≤ b.range.hi := by
    rcases Int.lt_or_le b.range.hi b.range.lo with q | q
    · have := cast_le (K := K) (show b.range.hi + 1 ≤ b.range.lo by omega); rw [cast_add, cast_one] at this
      have := OrderedRing.zero_lt_one (R := K); have := hb.1.1; have := hb.1.2; grind
    · exact q
  have h1 : (exactly one).holds (1 : K) := by simp only [exactly, I.holds]; grind
  have k := divB_holds order dq h1 hb.1
  have hw := under_holds g hm p dw hb (fit_holds' du k.2)
  have e : x / y = x * (1 / y) := by grind
  rw [e] at hr ⊢; exact mul_holds g hm d ha hw hr
theorem div_holds {range : I} {a b r : Sloped} (n : b.range.lo ≤ 0 → b.range.hi < 0) (d : m.div range a b = some r) {x y : K} (ha : a.holds o x) (hb : b.holds o y)
    (hr : range.holds (x / y)) : r.holds o (x / y) := by
  unfold Middle.div at d; split at d
  · exact above_holds' g hm (by assumption) d ha hb hr
  · rename_i q; simp only [Option.bind_eq_some_iff] at d; obtain ⟨u, du, v, dv, d⟩ := d
    have e : x / y = -x / -y := by grind
    have hv := neg_holds g hm dv hb
    have p : 0 < v.range.lo := neg_range dv (n (by omega))
    rw [e] at hr ⊢; exact above_holds' g hm p d (neg_holds g hm du ha) hv hr
end

/-- The greater of two, or the lesser. -/
def Middle.pick (m : Middle) (range : I) (a b : Sloped) (isMost : Bool) : Option Sloped :=
  (fit (subB a.range b.range)).bind fun g => (m.mix g one a (-one) b ⟨0, 0⟩).bind fun g =>
  if g.range.hi ≤ 0 then some (if isMost then b else a) else if 0 ≤ g.range.lo then some (if isMost then a else b) else
  let k := g.range.hi * one / (g.range.hi - g.range.lo)
  let u := max (up (-k * g.range.lo) one) (up ((one - k) * g.range.hi) one)
  if isMost then m.mix range k a (one - k) b ⟨0, u⟩ else m.mix range (one - k) a k b ⟨-u, 0⟩

section
variable [Number K] {m : Middle} (g : m.good) {o : V K} (hm : m.holds o)
include g hm
theorem pick_holds {range : I} {a b r : Sloped} (isMost : Bool) (d : m.pick range a b isMost = some r) {x y : K} (ha : a.holds o x) (hb : b.holds o y)
    (hr : range.holds (if isMost then greater x y else lesser x y)) : r.holds o (if isMost then greater x y else lesser x y) := by
  have s := one_cast_pos (K := K)
  simp only [Middle.pick, Option.bind_eq_some_iff] at d; obtain ⟨q, dq, w, dw, d⟩ := d
  have hw : w.holds o (x - y) := mix_holds g hm dw ha hb (fit_holds' dq (subB_holds ha.1 hb.1))
    (by rw [cast_neg]; simp only [cast_zero]; grind) (by rw [cast_neg]; simp only [cast_zero]; grind)
  have w1 := hw.1.1; have w2 := hw.1.2
  split at d
  · rename_i n; have n := cast_le (K := K) n; rw [cast_zero] at n
    have : x ≤ y := le_of_mul s (by grind)
    cases isMost <;> simp only [Bool.false_eq_true, ite_true, ite_false, Option.some.injEq] at d ⊢ <;> subst d
    · rw [show lesser x y = x by simp only [lesser]; grind]; exact ha
    · rw [show greater x y = y by simp only [greater]; grind]; exact hb
  · split at d
    · rename_i n; have n := cast_le (K := K) n; rw [cast_zero] at n
      have : y ≤ x := le_of_mul s (by grind)
      cases isMost <;> simp only [Bool.false_eq_true, ite_true, ite_false, Option.some.injEq] at d ⊢ <;> subst d
      · rw [show lesser x y = y by simp only [lesser]; grind]; exact hb
      · rw [show greater x y = x by simp only [greater]; grind]; exact ha
    · rename_i n1 n2
      have k0 : 0 ≤ w.range.hi * one / (w.range.hi - w.range.lo) := Int.ediv_nonneg (Int.mul_nonneg (by omega) (by decide)) (by omega)
      have k1 : w.range.hi * one / (w.range.hi - w.range.lo) ≤ one := by
        have : w.range.hi * one ≤ one * (w.range.hi - w.range.lo) := by
          rw [Int.mul_comm]; exact Int.mul_le_mul_of_nonneg_left (by omega) (by decide)
        have := Int.ediv_le_ediv (show 0 < w.range.hi - w.range.lo by omega) this
        rwa [Int.mul_ediv_cancel _ (by omega)] at this
      generalize w.range.hi * one / (w.range.hi - w.range.lo) = k at *
      have u1 := le_up (K := K) (-k * w.range.lo) (show 0 < one by decide); have u2 := le_up (K := K) ((one - k) * w.range.hi) (show 0 < one by decide)
      have mx := cast_max (K := K) (up (-k * w.range.lo) one) (up ((one - k) * w.range.hi) one)
      have u0 : (0 : K) ≤ ((up ((one - k) * w.range.hi) one : Int) : K) := by
        have a := cast_le (K := K) (Int.mul_nonneg (show 0 ≤ one - k by omega) (show 0 ≤ w.range.hi by omega)); rw [cast_zero] at a
        exact le_of_mul s (by grind)
      generalize max (up (-k * w.range.lo) one) (up ((one - k) * w.range.hi) one) = u at *
      have v1 := times_le (show 0 ≤ (one : K) by grind) mx.1; have v2 := times_le (show 0 ≤ (one : K) by grind) mx.2
      rw [cast_mul, cast_neg] at u1; rw [cast_mul, cast_sub] at u2
      have k0 := cast_le (K := K) k0; have k1 := cast_le (K := K) k1; rw [cast_zero] at k0
      cases isMost <;> simp only [Bool.false_eq_true, ite_true, ite_false] at d ⊢ hr
      · have key := greater_share (a := x * (one : K)) (b := y * (one : K)) (c := x * (one : K) + y * (one : K) - lesser x y * (one : K)) (k := (k : K)) (u := (u : K)) (l := (w.range.lo : K)) (h := (w.range.hi : K))
          s k0 k1 (by grind) (by grind) (by grind) (by grind) (by grind)
          (by simp only [lesser]; split
              · right; have := times_le (show 0 ≤ (one : K) by grind) (show x ≤ y by assumption); grind
              · left; have := times_le (show 0 ≤ (one : K) by grind) (show y ≤ x by grind); grind)
        exact mix_holds g hm d ha hb hr (by rw [cast_sub]; simp only [cast_neg]; grind) (by rw [cast_sub]; simp only [cast_zero]; grind)
      · have key := greater_share (a := x * (one : K)) (b := y * (one : K)) (c := greater x y * (one : K)) (k := (k : K)) (u := (u : K)) (l := (w.range.lo : K)) (h := (w.range.hi : K))
          s k0 k1 (by grind) (by grind) (by grind) (by grind) (by grind)
          (by simp only [greater]; split
              · right; have := times_le (show 0 ≤ (one : K) by grind) (show x ≤ y by assumption); grind
              · left; have := times_le (show 0 ≤ (one : K) by grind) (show y ≤ x by grind); grind)
        exact mix_holds g hm d ha hb hr (by rw [cast_sub]; simp only [cast_zero]; grind) (by rw [cast_sub]; grind)
end

/-! ## Waves -/
/-- For an angle of at most `d` degrees: how far its cosine can be below one, and its sine from the angle itself. -/
def bendB (d : Int) : Int × Int :=
  let r := up (d * 74961321) one; let u := up (r * r) one
  (u / 2 + 1024, up (u * r) one / 6 + 1024)
def Middle.sin (m : Middle) (range : I) (a : Sloped) : Option Sloped :=
  let s := a.range.middle; let d := max (a.range.hi - s) (s - a.range.lo)
  if right < d ∨ 1152921504606846976 < size s then some (level range) else
  let sine := sinB (exactly s); let cosine := sinB (exactly (s + right))
  (fit (mulB cosine ⟨74961320, 74961321⟩)).bind fun rate =>
  let k := rate.middle; let b := bendB d
  let off := up (max (rate.hi - k) (k - rate.lo) * d) one + 1 + b.2
  let low := (-b.1 * max sine.hi 0) / one; let high := up (-b.1 * min sine.lo 0) one
  m.only range k a ⟨sine.lo - up (k * s) one - off + low, sine.hi - k * s / one + off + high⟩

section
variable [Curves K]
theorem sin_plus (p q : K) : Curves.sin (p + q) = Curves.sin p * Curves.sin (q + ((90 : Int) : K)) + Curves.sin (p + ((90 : Int) : K)) * Curves.sin q := by
  have h := Curves.sin_sub p (-q); rw [Curves.sin_neg] at h
  have m := sin_mirror (q + ((90 : Int) : K))
  have e : ((180 : Int) : K) = ((90 : Int) : K) + ((90 : Int) : K) := add_is _ (by decide)
  rw [show ((180 : Int) : K) - (q + ((90 : Int) : K)) = -q + ((90 : Int) : K) by grind] at m
  rw [m] at h; rw [show p - -q = p + q by grind] at h; grind
/-- One less twice the square of the sine of half of it. -/
theorem cos_half (h : K) : Curves.sin (h + h + ((90 : Int) : K)) = 1 - 2 * (Curves.sin h * Curves.sin h) := by
  have e : ((180 : Int) : K) = ((90 : Int) : K) + ((90 : Int) : K) := add_is _ (by decide)
  have t := Curves.sin_half h
  have a := sin_plus (h + ((90 : Int) : K)) h
  have b := sin_plus (h + ((90 : Int) : K)) (-h)
  have m := sin_mirror (h + ((90 : Int) : K))
  rw [show ((180 : Int) : K) - (h + ((90 : Int) : K)) = -h + ((90 : Int) : K) by grind] at m
  rw [show h + ((90 : Int) : K) + ((90 : Int) : K) = h + ((180 : Int) : K) by grind, t] at a b
  rw [show h + ((90 : Int) : K) + -h = ((90 : Int) : K) by grind, sin_right, Curves.sin_neg, m] at b
  rw [show h + h + ((90 : Int) : K) = h + ((90 : Int) : K) + h by grind, a]; grind
theorem unit_part {a t : K} (a0 : 0 ≤ a) (a1 : a ≤ 1) (t0 : 0 ≤ t) (t1 : t ≤ 1) : 0 ≤ 1 - a * t ∧ 1 - a * t ≤ 1 := by
  have := times_nonneg a0 t0; have := times_le t0 a1; constructor <;> grind
theorem share_of {u : K} (n : Int) (h : 4 ≤ n) (u0 : 0 ≤ u) (u4 : u ≤ ((4 : Int) : K)) : 0 ≤ u / (n : K) ∧ u / (n : K) ≤ 1 := by
  have p := cast_pos (K := K) (show 0 < n by omega); have q := cast_le (K := K) h
  have e : u / (n : K) * (n : K) = u := by grind
  exact ⟨le_of_mul p (by grind), le_of_mul p (by grind)⟩
theorem start_near {r : K} (h : 0 ≤ r) (u4 : r * r ≤ ((4 : Int) : K)) : r - r * (r * r / ((6 : Int) : K)) ≤ sinStart r ∧ sinStart r ≤ r := by
  have u0 := square_nonneg r
  have s := fun n h => share_of (u := r * r) n h u0 u4
  have o := pos_one (K := K)
  have t5 := unit_part (s 110 (by decide)).1 (s 110 (by decide)).2 (t := 1) (by grind) (by grind)
  rw [show r * r / ((110 : Int) : K) * 1 = r * r / ((110 : Int) : K) by grind] at t5
  have t4 := unit_part (s 72 (by decide)).1 (s 72 (by decide)).2 t5.1 t5.2
  have t3 := unit_part (s 42 (by decide)).1 (s 42 (by decide)).2 t4.1 t4.2
  have t2 := unit_part (s 20 (by decide)).1 (s 20 (by decide)).2 t3.1 t3.2
  have a := s 6 (by decide)
  unfold sinStart; simp only
  generalize 1 - r * r / ((20 : Int) : K) * (1 - r * r / ((42 : Int) : K) * (1 - r * r / ((72 : Int) : K) * (1 - r * r / ((110 : Int) : K)))) = t at *
  generalize r * r / ((6 : Int) : K) = q at *
  have x := times_nonneg h (times_nonneg a.1 t2.1); have y := times_nonneg h (times_nonneg a.1 (show 0 ≤ 1 - t by grind))
  constructor <;> grind
/-- The sine of a small angle is nearly the angle. `r` is in parts, and at least the angle in radians. -/
theorem sin_small {x : K} (h : 0 ≤ x) (h90 : x ≤ ((90 : Int) : K)) : let r := x * (Curves.degree : K)
    0 ≤ r ∧ r * ((5 : Int) : K) ≤ ((8 : Int) : K) ∧ r - r * (r * r / ((6 : Int) : K)) ≤ Curves.sin x ∧ Curves.sin x * (one : K) ≤ r * (one : K) + ((256 : Int) : K) := by
  have s := one_cast_pos (K := K)
  intro r
  have d1 := Curves.degree_low (K := K); have d2 := Curves.degree_high (K := K)
  have p := cast_pos (K := K) (show (0:Int) < 74961320 by decide)
  have deg0 : 0 ≤ (Curves.degree : K) := le_of_mul s (by grind)
  have r0 : 0 ≤ r := times_nonneg h deg0
  have r1 : r * ((5 : Int) : K) ≤ ((8 : Int) : K) := by
    apply le_of_mul s
    have a := times_le (show 0 ≤ (Curves.degree : K) * (one : K) by grind) h90
    have b := times_le (show 0 ≤ ((90 : Int) : K) by have := cast_pos (K := K) (show (0:Int) < 90 by decide); grind) d2
    have c := cast_le (K := K) (show (74961321 : Int) * 90 * 5 ≤ 8 * one by decide); rw [cast_mul, cast_mul, cast_mul] at c
    have f := cast_pos (K := K) (show (0:Int) < 5 by decide)
    have g := times_le (show 0 ≤ ((5 : Int) : K) by grind) a
    have g' := times_le (show 0 ≤ ((5 : Int) : K) by grind) b
    have e : r * (one : K) = x * ((Curves.degree : K) * (one : K)) := by grind
    grind
  have u4 : r * r ≤ ((4 : Int) : K) := by
    have f := cast_pos (K := K) (show (0:Int) < 5 by decide)
    have two : r ≤ ((2 : Int) : K) := by
      apply le_of_mul f; have := mul_is (K := K) (a := 2) (b := 5) 10 (by decide); have := cast_le (K := K) (show (8:Int) ≤ 10 by decide); grind
    have := sq_le r0 two; have := mul_is (K := K) (a := 2) (b := 2) 4 (by decide); grind
  have b := start_near r0 u4
  have l := Curves.sin_low x h h90; have k := Curves.sin_high x h h90
  refine ⟨r0, r1, by grind, ?_⟩
  have t : (one : K) = ((16777216 : Int) : K) * ((256 : Int) : K) := mul_is _ (by decide)
  have c := cast_pos (K := K) (show (0:Int) < 256 by decide)
  have := times_le (show 0 ≤ ((256 : Int) : K) by grind) k
  have := times_le (show 0 ≤ (one : K) by grind) b.2
  rw [t] at *; grind
/-- How far a small angle's sine is from the angle, and its cosine from one, for an angle that is not below zero. -/
theorem bend_up {x : K} {d : Int} (h : 0 ≤ x) (hd : x * (one : K) ≤ (d : K)) (h90 : d ≤ right) :
    Curves.sin x * (one : K) - x * (Curves.degree : K) * (one : K) ≤ ((bendB d).2 : K) ∧ x * (Curves.degree : K) * (one : K) - Curves.sin x * (one : K) ≤ ((bendB d).2 : K) ∧
    0 ≤ (1 - Curves.sin (x + ((90 : Int) : K))) * (one : K) ∧ (1 - Curves.sin (x + ((90 : Int) : K))) * (one : K) ≤ ((bendB d).1 : K) := by
  have s := one_cast_pos (K := K)
  have x90 : x ≤ ((90 : Int) : K) := by
    have := cast_le (K := K) h90; rw [show (right : K) = ((90 : Int) : K) * (one : K) from mul_is _ (by decide)] at this
    exact le_of_mul s (by grind)
  have a := sin_small h x90
  -- half of the angle
  have two : ((2 : Int) : K) = 2 := cast_two
  let y := x / 2
  have ey : y + y = x := by simp only [y]; grind
  have y0 : 0 ≤ y := by
    by_cases q : 0 ≤ y
    · exact q
    · grind
  have b := sin_small y0 (by grind)
  have c := cos_half y; rw [ey] at c
  have sy0 := sin_not_neg y0 (show y ≤ ((180 : Int) : K) by have := cast_le (K := K) (show (90:Int) ≤ 180 by decide); grind)
  simp only at a b
  -- the angle in radians, in parts, and its square and cube
  have d2 := Curves.degree_high (K := K); have d1 := Curves.degree_low (K := K)
  have p := cast_pos (K := K) (show (0:Int) < 74961320 by decide)
  have rR : x * (Curves.degree : K) * (one : K) ≤ ((up (d * 74961321) one : Int) : K) := by
    have u := le_up (K := K) (d * 74961321) (show 0 < one by decide); rw [cast_mul] at u
    have e1 := times_le (show 0 ≤ (Curves.degree : K) * (one : K) by grind) hd
    have d0 : (0 : K) ≤ (d : K) := by have := times_nonneg h (show 0 ≤ (one : K) by grind); grind
    have e2 := times_le d0 d2
    apply le_of_mul s; grind
  have er : y * (Curves.degree : K) + y * (Curves.degree : K) = x * (Curves.degree : K) := by rw [← ey]; grind
  have eq2 : (bendB d).2 = up (up (up (d * 74961321) one * up (d * 74961321) one) one * up (d * 74961321) one) one / 6 + 1024 := rfl
  have eq1 : (bendB d).1 = up (up (d * 74961321) one * up (d * 74961321) one) one / 2 + 1024 := rfl
  rw [eq1, eq2]
  generalize up (d * 74961321) one = R at *
  have u1 := le_up (K := K) (R * R) (show 0 < one by decide); have u2 := le_up (K := K) (up (R * R) one * R) (show 0 < one by decide)
  rw [cast_mul] at u1 u2
  generalize up (R * R) one = U at *; generalize up (U * R) one = N at *
  generalize x * (Curves.degree : K) = r at *; generalize y * (Curves.degree : K) = q at *
  have r0 := a.1
  have rr : r * r * (one : K) ≤ (U : K) := by
    have := sq_le (times_nonneg r0 (show 0 ≤ (one : K) by grind)) rR
    exact le_of_mul s (by grind)
  have U0 : 0 ≤ (U : K) := by have := times_nonneg (square_nonneg r) (show 0 ≤ (one : K) by grind); grind
  have rrr : r * (r * r) * (one : K) ≤ (N : K) := by
    have e1 := times_le r0 rr
    have e2 := times_le U0 rR
    have e3 : r * (U : K) ≤ (N : K) := le_of_mul s (by grind)
    grind
  have n6 := cast_le (K := K) (show N ≤ (N / 6 + 1) * 6 by omega); rw [cast_mul, cast_add, cast_one] at n6
  have n2 := cast_le (K := K) (show U ≤ (U / 2 + 1) * 2 by omega); rw [cast_mul, cast_add, cast_one, two] at n2
  have p6 := cast_pos (K := K) (show (0:Int) < 6 by decide)
  have cube : r * (r * r / ((6 : Int) : K)) * (one : K) ≤ ((N / 6 : Int) : K) + 1 := by
    apply le_of_mul p6; have : r * (r * r / ((6 : Int) : K)) * (one : K) * ((6 : Int) : K) = r * (r * r) * (one : K) := by grind
    grind
  have c1 := cast_le (K := K) (show (1:Int) ≤ 1024 by decide); have c2 := cast_le (K := K) (show (256:Int) ≤ 1024 by decide)
  rw [cast_one] at c1
  have NN : (0 : K) ≤ ((N / 6 : Int) : K) + 1 := by
    have := times_nonneg r0 (times_nonneg (share_of (u := r * r) 6 (by decide) (square_nonneg r) ?_).1 (show 0 ≤ (one : K) by grind))
    · grind
    · have f := cast_pos (K := K) (show (0:Int) < 5 by decide)
      have t2 : r ≤ ((2 : Int) : K) := by
        apply le_of_mul f; have := mul_is (K := K) (a := 2) (b := 5) 10 (by decide); have := cast_le (K := K) (show (8:Int) ≤ 10 by decide); grind
      have := sq_le r0 t2; have := mul_is (K := K) (a := 2) (b := 2) 4 (by decide); grind
  have t0 := times_le (show 0 ≤ (one : K) by grind) a.2.2.1
  refine ⟨?_, ?_, ?_, ?_⟩
  · have n0 : 0 ≤ N / 6 := by
      have := lt_of_cast (K := K) (a := 0) (b := N / 6 + 1 + 1) (by rw [cast_zero, cast_add, cast_add, cast_one]; have := pos_one (K := K); grind)
      have : 0 ≤ N := by
        have := times_nonneg (times_nonneg r0 (square_nonneg r)) (show 0 ≤ (one : K) by grind)
        have := lt_of_cast (K := K) (a := 0) (b := N + 1) (by rw [cast_zero, cast_add, cast_one]; have := pos_one (K := K); grind)
        omega
      omega
    have n0 := cast_le (K := K) n0; rw [cast_zero] at n0; rw [cast_add]; have := a.2.2.2; grind
  · rw [cast_add]; grind
  · rw [c]; have := times_nonneg (square_nonneg (Curves.sin y)) (show 0 ≤ (one : K) by grind); grind
  · rw [c, cast_add]
    generalize Curves.sin y = w at *
    have e : 1 - (1 - 2 * (w * w)) = 2 * (w * w) := by grind
    rw [e]
    have w1 : w * (one : K) ≤ q * (one : K) + ((256 : Int) : K) := b.2.2.2
    have w2 := sq_le (times_nonneg sy0 (show 0 ≤ (one : K) by grind)) w1
    have o256 : (one : K) = ((16777216 : Int) : K) * ((256 : Int) : K) := mul_is _ (by decide)
    have p256 := cast_pos (K := K) (show (0:Int) < 256 by decide)
    have f := cast_pos (K := K) (show (0:Int) < 5 by decide)
    have r1 := a.2.1
    -- all of it once more times 2^32
    have k1 : 2 * (w * w) * (one : K) * (one : K) ≤ 2 * (q * q) * (one : K) * (one : K) + 4 * q * (one : K) * ((256 : Int) : K) + 2 * (((256 : Int) : K) * ((256 : Int) : K)) := by grind
    have k2 : 4 * (q * q) * (one : K) ≤ (U : K) := by
      have : r * r = 4 * (q * q) := by rw [← er]; grind
      rw [this] at rr; exact rr
    have k3 : 2 * (q * q) * (one : K) ≤ ((U / 2 : Int) : K) + 1 := by grind
    have k4 := times_le (show 0 ≤ (one : K) by grind) k3
    have k5 : 4 * q * ((5 : Int) : K) ≤ ((16 : Int) : K) := by have := add_is (K := K) (a := 8) (b := 8) 16 (by decide); grind
    have k6 := times_le (show 0 ≤ (one : K) * ((256 : Int) : K) by have := times_pos s p256; grind) k5
    have k7 : 2 * (((256 : Int) : K) * ((256 : Int) : K)) ≤ (one : K) := by
      rw [← two, ← cast_mul, ← cast_mul]; exact cast_le (by decide)
    have k8 := cast_le (K := K) (show (16:Int) * 256 + 5 + 5 ≤ 1024 * 5 by decide); rw [cast_add, cast_add, cast_mul, cast_mul] at k8
    have k9 := times_le (show 0 ≤ (one : K) by grind) k8
    apply le_of_mul s; apply le_of_mul f
    grind
/-- The same for either sign: with the sine of the middle `S`, its cosine `C`, and the angle `x` from there. -/
theorem bend_line {x : K} {d : Int} (h1 : -(d : K) ≤ x * (one : K)) (h2 : x * (one : K) ≤ (d : K)) (h90 : d ≤ right) :
    -((bendB d).2 : K) ≤ Curves.sin x * (one : K) - x * (Curves.degree : K) * (one : K) ∧ Curves.sin x * (one : K) - x * (Curves.degree : K) * (one : K) ≤ ((bendB d).2 : K) ∧
    0 ≤ (1 - Curves.sin (x + ((90 : Int) : K))) * (one : K) ∧ (1 - Curves.sin (x + ((90 : Int) : K))) * (one : K) ≤ ((bendB d).1 : K) := by
  by_cases q : 0 ≤ x
  · have := bend_up q h2 h90; grind
  · have k := bend_up (x := -x) (by grind) (by grind) h90
    have m := sin_mirror (x + ((90 : Int) : K))
    have e : ((180 : Int) : K) = ((90 : Int) : K) + ((90 : Int) : K) := add_is _ (by decide)
    rw [show ((180 : Int) : K) - (x + ((90 : Int) : K)) = -x + ((90 : Int) : K) by grind] at m
    rw [m, Curves.sin_neg] at k; grind
/-- What is at most `b` in size, times something between `l` and `h`. -/
theorem size_times {x y b c : K} (h1 : -b ≤ x) (h2 : x ≤ b) (g1 : -c ≤ y) (g2 : y ≤ c) : -(b * c) ≤ x * y ∧ x * y ≤ b * c := by
  have b0 : 0 ≤ b := by grind
  have a1 := times_le b0 g1; have a2 := times_le b0 g2
  exact ⟨line_low h1 h2 (by grind) (by grind), line_high h1 h2 (by grind) (by grind)⟩
theorem sin_any (x : K) : -1 ≤ Curves.sin x ∧ Curves.sin x ≤ 1 := by
  have s := one_cast_pos (K := K)
  -- a square that is one with the square of the cosine
  have a := sin_plus (x + ((90 : Int) : K)) (-x)
  have m := sin_mirror (x + ((90 : Int) : K)); have t := Curves.sin_half x
  have e : ((180 : Int) : K) = ((90 : Int) : K) + ((90 : Int) : K) := add_is _ (by decide)
  rw [show ((180 : Int) : K) - (x + ((90 : Int) : K)) = -x + ((90 : Int) : K) by grind] at m
  rw [show x + ((90 : Int) : K) + ((90 : Int) : K) = x + ((180 : Int) : K) by grind, t, show x + ((90 : Int) : K) + -x = ((90 : Int) : K) by grind, sin_right,
    Curves.sin_neg, m] at a
  have c := square_nonneg (Curves.sin (x + ((90 : Int) : K)))
  have o := pos_one (K := K)
  have u := le_of_sq_le (a := Curves.sin x) (b := 1) (by grind) (by grind); have v := le_of_sq_le (a := -Curves.sin x) (b := 1) (by grind) (by grind)
  constructor <;> grind
theorem sin_holds {m : Middle} (g : m.good) {o : V K} (hm : m.holds o) {range : I} {a r : Sloped} (d : m.sin range a = some r) {x : K} (ha : a.holds o x)
    (hr : range.holds (Curves.sin x)) : r.holds o (Curves.sin x) := by
  have s := one_cast_pos (K := K)
  have s0 : 0 ≤ (one : K) := by grind
  unfold Middle.sin at d; simp only at d; split at d
  · cases d; exact level_holds o hr
  rename_i n; simp only [Option.bind_eq_some_iff] at d; obtain ⟨rate, dr, d⟩ := d
  have hd : max (a.range.hi - a.range.middle) (a.range.middle - a.range.lo) ≤ right := by omega
  have mx := cast_max (K := K) (a.range.hi - a.range.middle) (a.range.middle - a.range.lo)
  generalize max (a.range.hi - a.range.middle) (a.range.middle - a.range.lo) = D at *
  generalize a.range.middle = c at *
  rw [cast_sub, cast_sub] at mx
  have hs := sinB_holds (exact_part (K := K) c)
  have hc := sinB_holds (exact_part (K := K) (c + right))
  have e90 : ((c + right : Int) : K) / (one : K) = (c : K) / (one : K) + ((90 : Int) : K) := by
    rw [cast_add, show (right : K) = ((90 : Int) : K) * (one : K) from mul_is _ (by decide)]; grind
  rw [e90] at hc
  have hrate := fit_holds dr (mulB_holds hc degree_holds)
  let y : K := x - (c : K) / (one : K)
  have ey : y * (one : K) = x * (one : K) - (c : K) := by simp only [y]; grind
  have b := bend_line (x := y) (d := D) (by have := ha.1.1; grind) (by have := ha.1.2; grind) hd
  have sp := sin_plus ((c : K) / (one : K)) y
  rw [show (c : K) / (one : K) + y = x by simp only [y]; grind] at sp
  have cc := sin_any ((c : K) / (one : K) + ((90 : Int) : K))
  generalize Curves.sin ((c : K) / (one : K)) = S at *; generalize Curves.sin ((c : K) / (one : K) + ((90 : Int) : K)) = C at *
  generalize Curves.sin (y + ((90 : Int) : K)) = c' at *; generalize Curves.sin y = s' at *
  have sine1 := hs.1; have sine2 := hs.2
  generalize sinB (exactly c) = sine at *
  generalize rate.middle = k at *
  have mr := cast_max (K := K) (rate.hi - k) (k - rate.lo)
  have ur := le_up (K := K) (max (rate.hi - k) (k - rate.lo) * D) (show 0 < one by decide)
  generalize max (rate.hi - k) (k - rate.lo) = w at *
  rw [cast_mul] at ur; rw [cast_sub, cast_sub] at mr
  have mh := cast_max (K := K) sine.hi 0; have ml := cast_min (K := K) sine.lo 0
  rw [cast_zero] at mh ml
  have dl := down_le (K := K) (-(bendB D).1 * max sine.hi 0) (show 0 < one by decide)
  have uh := le_up (K := K) (-(bendB D).1 * min sine.lo 0) (show 0 < one by decide)
  rw [cast_mul, cast_neg] at dl uh
  have dk := down_le (K := K) (k * c) (show 0 < one by decide); have uk := le_up (K := K) (k * c) (show 0 < one by decide)
  rw [cast_mul] at dk uk
  generalize ((max sine.hi 0 : Int) : K) = sh at *; generalize ((min sine.lo 0 : Int) : K) = sl at *
  generalize ((bendB D).1 : K) = B at *
  have o1 := pos_one (K := K)
  -- the part of the sine: `S (c' - 1)`
  have p1 : -(B * sh) ≤ S * (one : K) * ((c' - 1) * (one : K)) ∧ S * (one : K) * ((c' - 1) * (one : K)) ≤ -(B * sl) := by
    have n1 : 0 ≤ (1 - c') * (one : K) := b.2.2.1
    have a1 := times_le n1 (show S * (one : K) ≤ sh by grind); have a2 := times_le n1 (show sl ≤ S * (one : K) by grind)
    have a3 := times_le (show 0 ≤ sh by grind) b.2.2.2; have a4 := times_le (show 0 ≤ -sl by grind) b.2.2.2
    constructor <;> grind
  -- the part of the cosine that is not a line: `C (s' - y)`
  have p2 := size_times (x := C) (y := s' * (one : K) - y * (Curves.degree : K) * (one : K)) (b := 1) (c := ((bendB D).2 : K)) cc.1 cc.2 b.1 b.2.1
  -- what the rate is off
  have p3 := size_times (x := C * (Curves.degree : K) * (one : K) - (k : K)) (y := y * (one : K)) (b := (w : K)) (c := (D : K)) (by have := hrate.1; grind) (by have := hrate.2; grind)
    (by have := ha.1.1; grind) (by have := ha.1.2; grind)
  have whole : Curves.sin x * (one : K) * (one : K) - (k : K) * (x * (one : K)) = S * (one : K) * (one : K) + S * (one : K) * ((c' - 1) * (one : K))
      + C * (s' * (one : K) - y * (Curves.degree : K) * (one : K)) * (one : K) + (C * (Curves.degree : K) * (one : K) - (k : K)) * (y * (one : K)) - (k : K) * (c : K) := by
    have : (k : K) * (x * (one : K)) = (k : K) * (y * (one : K)) + (k : K) * (c : K) := by rw [ey]; grind
    rw [this, sp]; grind
  have q1 := times_le s0 p2.1; have q2 := times_le s0 p2.2; have q3 := times_le s0 sine1; have q4 := times_le s0 sine2
  refine only_holds g hm d ha hr ?_ ?_ <;> simp only [cast_add, cast_sub, cast_one] <;> rw [whole] <;> grind
end

/-! ## The whole formula -/
/-- Bounds over a box and a plane, step by step. A step that has no rule here counts as level. -/
def F.slope (b : Box) (m : Middle) : F → Option Sloped
  | .ax i => (fit (b.at i)).map fun r => match i with
    | 0 => ⟨r, ⟨one, 0, 0⟩, exactly m.at'.x⟩ | 1 => ⟨r, ⟨0, one, 0⟩, exactly m.at'.y⟩ | 2 => ⟨r, ⟨0, 0, one⟩, exactly m.at'.z⟩ | _ => level r
  | .c n d => (fit ⟨n * one / (2 ^ d : Nat), up (n * one) (2 ^ d : Nat)⟩).map level
  | .add x y => (x.slope b m).bind fun u => (y.slope b m).bind fun v => (fit (addB u.range v.range)).bind fun r => m.mix r one u one v ⟨0, 0⟩
  | .sub x y => (x.slope b m).bind fun u => (y.slope b m).bind fun v => (fit (subB u.range v.range)).bind fun r => m.mix r one u (-one) v ⟨0, 0⟩
  | .mul x y => if x = y then (x.slope b m).bind fun u => (fit (squareB u.range)).bind fun r => m.square r u
    else (x.slope b m).bind fun u => (y.slope b m).bind fun v => (fit (mulB u.range v.range)).bind fun r => m.mul r u v
  | .div x y => (x.slope b m).bind fun u => (y.slope b m).bind fun v => ((divB u.range v.range).bind fit).bind fun r => m.div r u v
  | .min x y => (x.slope b m).bind fun u => (y.slope b m).bind fun v => (fit (minB u.range v.range)).bind fun r => m.pick r u v false
  | .max x y => (x.slope b m).bind fun u => (y.slope b m).bind fun v => (fit (maxB u.range v.range)).bind fun r => m.pick r u v true
  | .sqrt x => (x.slope b m).bind fun u => ((sqrtB u.range).bind fit).bind fun r => m.sqrt r u
  | .sin x => (x.slope b m).bind fun u => (fit (sinB u.range)).bind fun r => m.sin r u
  | .angle y x => (y.slope b m).bind fun u => (x.slope b m).bind fun v => (fit (angleB u.range v.range)).map level
  | .exp x => (x.slope b m).bind fun u => ((expB u.range).bind fit).map level
  | .ln x => (x.slope b m).bind fun u => ((lnB u.range).bind fit).map level
  | .floor x => (x.slope b m).bind fun u => (fit (floorB u.range)).map level
  | .le x y => (x.slope b m).bind fun u => (y.slope b m).bind fun v => (fit (leB u.range v.range)).map level
  | .pick t x y => (t.slope b m).bind fun r =>
    if 0 < r.range.lo then x.slope b m else if r.range.hi ≤ 0 then y.slope b m
    else (x.slope b m).bind fun u => (y.slope b m).bind fun v => (fit (hull u.range v.range)).map level

section
variable [Curves K]
/-- The way from the middle to a point, in parts. -/
def Middle.way (m : Middle) (p : Nat → K) : V K := ⟨p 0 * (one : K) - m.at'.x, p 1 * (one : K) - m.at'.y, p 2 * (one : K) - m.at'.z⟩
theorem new_good (b : Box) : (Middle.new b).good := by
  unfold Middle.good Middle.new; simp only
  generalize max ((b.at 0).hi - (b.at 0).middle) ((b.at 0).middle - (b.at 0).lo) + max ((b.at 1).hi - (b.at 1).middle) ((b.at 1).middle - (b.at 1).lo) + max ((b.at 2).hi - (b.at 2).middle) ((b.at 2).middle - (b.at 2).lo) = w
  have := Int.lt_ediv_add_one_mul_self w (show 0 < one by decide); omega
theorem new_holds (b : Box) (p : Nat → K) (h : b.holds p) : (Middle.new b).holds ((Middle.new b).way p) := by
  have side : ∀ (i : Nat) (q : Int), -((max ((b.at i).hi - q) (q - (b.at i).lo) : Int) : K) ≤ p i * (one : K) - (q : K) ∧ p i * (one : K) - (q : K) ≤ ((max ((b.at i).hi - q) (q - (b.at i).lo) : Int) : K) := by
    intro i q; have m := cast_max (K := K) ((b.at i).hi - q) (q - (b.at i).lo); rw [cast_sub, cast_sub] at m
    have := (h i).1; have := (h i).2; constructor <;> grind
  exact ⟨side 0 _, side 1 _, side 2 _⟩
/-- **The planes are right**, and where there are any the formula has a value. -/
theorem F.slope_holds (e : F) (b : Box) (m : Middle) (g : m.good) (p : Nat → K) (h : b.holds p) (hm : m.holds (m.way p)) :
    ∀ r, e.slope b m = some r → e.ok p ∧ r.holds (m.way p) (e.eval p) := by
  have s := one_cast_pos (K := K)
  induction e with
  | ax i =>
    intro r d; simp only [F.slope, Option.map_eq_some_iff] at d; obtain ⟨q, dq, d⟩ := d
    have k := fit_holds dq (h i)
    refine ⟨trivial, ?_⟩
    split at d <;> subst d
    · refine ⟨k, ?_, ?_⟩ <;> simp only [F.eval, dotK, Middle.way, exactly, cast_zero] <;> grind
    · refine ⟨k, ?_, ?_⟩ <;> simp only [F.eval, dotK, Middle.way, exactly, cast_zero] <;> grind
    · refine ⟨k, ?_, ?_⟩ <;> simp only [F.eval, dotK, Middle.way, exactly, cast_zero] <;> grind
    · exact level_holds _ k
  | c n d =>
    intro r e; simp only [F.slope, Option.map_eq_some_iff] at e; obtain ⟨q, dq, e⟩ := e; subst e
    have := F.range_holds (.c n d) b p h q dq; exact ⟨trivial, level_holds _ this.2⟩
  | add x y hx hy | sub x y hx hy =>
    intro r d; simp only [F.slope, Option.bind_eq_some_iff] at d
    obtain ⟨u, du, v, dv, q, dq, d⟩ := d
    have a := hx u du; have c := hy v dv
    refine ⟨⟨a.1, c.1⟩, ?_⟩
    first
      | exact mix_holds g hm d a.2 c.2 (fit_holds dq (addB_holds a.2.1 c.2.1)) (by simp only [cast_zero, F.eval]; grind) (by simp only [cast_zero, F.eval]; grind)
      | exact mix_holds g hm d a.2 c.2 (fit_holds dq (subB_holds a.2.1 c.2.1)) (by simp only [cast_neg, cast_zero, F.eval]; grind) (by simp only [cast_neg, cast_zero, F.eval]; grind)
  | mul x y hx hy =>
    intro r d; simp only [F.slope] at d; split at d
    · rename_i e; subst e; simp only [Option.bind_eq_some_iff] at d; obtain ⟨u, du, q, dq, d⟩ := d
      have a := hx u du
      exact ⟨⟨a.1, a.1⟩, square_holds g hm d a.2 (fit_holds dq (squareB_holds a.2.1))⟩
    · simp only [Option.bind_eq_some_iff] at d; obtain ⟨u, du, v, dv, q, dq, d⟩ := d
      have a := hx u du; have c := hy v dv
      exact ⟨⟨a.1, c.1⟩, mul_holds g hm d a.2 c.2 (fit_holds dq (mulB_holds a.2.1 c.2.1))⟩
  | div x y hx hy =>
    intro r d; simp only [F.slope, Option.bind_eq_some_iff] at d
    obtain ⟨u, du, v, dv, q, ⟨w, dw, dq⟩, d⟩ := d
    have a := hx u du; have c := hy v dv
    have k := divB_holds (holds_order c.2.1) dw a.2.1 c.2.1
    refine ⟨⟨a.1, c.1, k.1⟩, div_holds g hm (fun n => ?_) d a.2 c.2 (fit_holds dq k.2)⟩
    unfold divB at dw; split at dw
    · omega
    · split at dw
      · assumption
      · cases dw
  | min x y hx hy =>
    intro r d; simp only [F.slope, Option.bind_eq_some_iff] at d; obtain ⟨u, du, v, dv, q, dq, d⟩ := d
    have a := hx u du; have c := hy v dv
    exact ⟨⟨a.1, c.1⟩, pick_holds g hm false d a.2 c.2 (fit_holds dq (minB_holds a.2.1 c.2.1))⟩
  | max x y hx hy =>
    intro r d; simp only [F.slope, Option.bind_eq_some_iff] at d; obtain ⟨u, du, v, dv, q, dq, d⟩ := d
    have a := hx u du; have c := hy v dv
    exact ⟨⟨a.1, c.1⟩, pick_holds g hm true d a.2 c.2 (fit_holds dq (maxB_holds a.2.1 c.2.1))⟩
  | sqrt x hx =>
    intro r d; simp only [F.slope, Option.bind_eq_some_iff] at d; obtain ⟨u, du, q, dq, d⟩ := d
    have a := hx u du; have k := sqrt_holds g hm (Option.bind_eq_some_iff.2 dq) d a.2
    exact ⟨⟨a.1, k.1⟩, k.2⟩
  | sin x hx =>
    intro r d; simp only [F.slope, Option.bind_eq_some_iff] at d; obtain ⟨u, du, q, dq, d⟩ := d
    have a := hx u du; exact ⟨a.1, sin_holds g hm d a.2 (fit_holds dq (sinB_holds a.2.1))⟩
  | angle x y hx hy | le x y hx hy =>
    intro r d; simp only [F.slope, Option.bind_eq_some_iff, Option.map_eq_some_iff] at d; obtain ⟨u, du, v, dv, q, dq, d⟩ := d; subst d
    have a := hx u du; have c := hy v dv
    refine ⟨⟨a.1, c.1⟩, level_holds _ (fit_holds dq ?_)⟩
    first | exact angleB_holds a.2.1 c.2.1 | exact leB_holds a.2.1 c.2.1
  | exp x hx =>
    intro r d; simp only [F.slope, Option.bind_eq_some_iff, Option.map_eq_some_iff] at d; obtain ⟨u, du, q, ⟨w, dw, dq⟩, d⟩ := d; subst d
    have a := hx u du; exact ⟨a.1, level_holds _ (fit_holds dq (expB_holds dw a.2.1))⟩
  | ln x hx =>
    intro r d; simp only [F.slope, Option.bind_eq_some_iff, Option.map_eq_some_iff] at d; obtain ⟨u, du, q, ⟨w, dw, dq⟩, d⟩ := d; subst d
    have a := hx u du; have k := lnB_holds dw a.2.1; exact ⟨⟨a.1, k.1⟩, level_holds _ (fit_holds dq k.2)⟩
  | floor x hx =>
    intro r d; simp only [F.slope, Option.bind_eq_some_iff, Option.map_eq_some_iff] at d; obtain ⟨u, du, q, dq, d⟩ := d; subst d
    have a := hx u du; exact ⟨a.1, level_holds _ (fit_holds dq (floorB_holds a.2.1))⟩
  | pick t x y ht hx hy =>
    intro r d; simp only [F.slope, Option.bind_eq_some_iff] at d; obtain ⟨w, dw, d⟩ := d
    have a := ht w dw; have w1 := a.2.1.1; have w2 := a.2.1.2
    split at d
    · rename_i q; have := cast_pos (K := K) q
      have pos : 0 < t.eval p := by
        by_cases c : 0 < t.eval p
        · exact c
        · have := times_le (show 0 ≤ (one : K) by grind) (show t.eval p ≤ 0 by grind); grind
      have c := hx r d
      exact ⟨⟨a.1, fun _ => c.1, fun n => absurd pos n⟩, by simp only [F.eval]; rw [ite_eq_left pos]; exact c.2⟩
    · split at d
      · rename_i q; have := cast_le (K := K) q; rw [cast_zero] at this
        have neg : ¬ 0 < t.eval p := by intro c; have := times_pos c s; grind
        have c := hy r d
        exact ⟨⟨a.1, fun n => absurd n neg, fun _ => c.1⟩, by simp only [F.eval]; rw [ite_eq_right neg]; exact c.2⟩
      · simp only [Option.bind_eq_some_iff, Option.map_eq_some_iff] at d; obtain ⟨u, du, v, dv, q, dq, d⟩ := d; subst d
        have c := hx u du; have e := hy v dv
        refine ⟨⟨a.1, fun _ => c.1, fun _ => e.1⟩, level_holds _ (fit_holds dq ?_)⟩
        simp only [F.eval]; split
        · exact hull_left _ c.2.1
        · exact hull_right _ e.2.1
end
/-! ## It fits in 128 bits -/
/-- With factors up to 2⁶³ and 2⁶², what two rests and two slopes come to together is not longer. -/
theorem mix_fits (k l a b : Int) (k0 : -(2^63) ≤ k) (k1 : k ≤ 2^63) (l0 : -(2^62) ≤ l) (l1 : l ≤ 2^62) (a0 : -(2^62) ≤ a) (a1 : a ≤ 2^62) (b0 : -(2^62) ≤ b) (b1 : b ≤ 2^62) :
    -(2^126) ≤ k * a + l * b ∧ k * a + l * b ≤ 2^126 := by
  have p := (Int.mul_nonneg (show 0 ≤ 2^63 - k by omega) (show 0 ≤ 2^62 - a by omega)); have q := (Int.mul_nonneg (show 0 ≤ 2^63 + k by omega) (show 0 ≤ 2^62 + a by omega))
  have r := (Int.mul_nonneg (show 0 ≤ 2^63 - k by omega) (show 0 ≤ 2^62 + a by omega)); have s := (Int.mul_nonneg (show 0 ≤ 2^63 + k by omega) (show 0 ≤ 2^62 - a by omega))
  have t := (Int.mul_nonneg (show 0 ≤ 2^62 - l by omega) (show 0 ≤ 2^62 - b by omega)); have u := (Int.mul_nonneg (show 0 ≤ 2^62 + l by omega) (show 0 ≤ 2^62 + b by omega))
  have v := (Int.mul_nonneg (show 0 ≤ 2^62 - l by omega) (show 0 ≤ 2^62 + b by omega)); have w := (Int.mul_nonneg (show 0 ≤ 2^62 + l by omega) (show 0 ≤ 2^62 - b by omega))
  constructor <;> grind
end Geo
#print axioms Geo.fit_holds'
#print axioms Geo.level_holds
#print axioms Geo.least2_le
#print axioms Geo.abs_cast
#print axioms Geo.far_side
#print axioms Geo.far_holds'
#print axioms Geo.round_part
#print axioms Geo.mix_holds
#print axioms Geo.shift_holds
#print axioms Geo.taken_off
#print axioms Geo.chord_low
#print axioms Geo.chord_high
#print axioms Geo.root_line
#print axioms Geo.under_line
#print axioms Geo.greater_share
#print axioms Geo.neg_range
#print axioms Geo.mul_holds
#print axioms Geo.square_holds
#print axioms Geo.only_holds
#print axioms Geo.neg_holds
#print axioms Geo.sqrt_holds
#print axioms Geo.under_holds
#print axioms Geo.above_holds'
#print axioms Geo.div_holds
#print axioms Geo.pick_holds
#print axioms Geo.sin_plus
#print axioms Geo.cos_half
#print axioms Geo.unit_part
#print axioms Geo.share_of
#print axioms Geo.start_near
#print axioms Geo.sin_small
#print axioms Geo.bend_up
#print axioms Geo.bend_line
#print axioms Geo.size_times
#print axioms Geo.sin_any
#print axioms Geo.sin_holds
#print axioms Geo.new_good
#print axioms Geo.new_holds
#print axioms Geo.F.slope_holds
#print axioms Geo.mix_fits
