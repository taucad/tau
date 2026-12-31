import Promises
import Meet
import Gap
import Slopes
/-!
Cells: boxes that space is cut into, and what can be said of a formula and of the triangles in one. `core/src/claims/cells.rs`
does the same steps.
-/
namespace Geo
open Lean Grind
attribute [local instance] Ring.intCast Semiring.natCast
variable {K : Type}

/-! ## Cells -/
/-- A box in ticks, its skin included. -/
structure Cell where
  lo : P
  hi : P
deriving Repr, Inhabited
def P.along (p : P) : Axis → Int | .x => p.x | .y => p.y | .z => p.z
def P.put (p : P) (a : Axis) (k : Int) : P := match a with | .x => ⟨k, p.y, p.z⟩ | .y => ⟨p.x, k, p.z⟩ | .z => ⟨p.x, p.y, k⟩
def V.along (v : V K) : Axis → K | .x => v.x | .y => v.y | .z => v.z
def Cell.below (c : Cell) (a : Axis) (k : Int) : Cell := ⟨c.lo, c.hi.put a (min k (c.hi.along a))⟩
def Cell.above (c : Cell) (a : Axis) (k : Int) : Cell := ⟨c.lo.put a (max k (c.lo.along a)), c.hi⟩
/-- One tick larger all round, so that a cell without a triangle lies in open space with its skin. -/
def Cell.grown (c : Cell) : Zone := ⟨(false, false, false), ⟨c.lo.x - 1, c.lo.y - 1, c.lo.z - 1⟩, ⟨c.hi.x + 1, c.hi.y + 1, c.hi.z + 1⟩, 0⟩
def Cell.has (c : Cell) (p : P) : Bool :=
  decide (c.lo.x ≤ p.x) && decide (p.x ≤ c.hi.x) && decide (c.lo.y ≤ p.y) && decide (p.y ≤ c.hi.y) && decide (c.lo.z ≤ p.z) && decide (p.z ≤ c.hi.z)
def Cell.holds [Number K] (c : Cell) (v : V K) : Prop := ∀ a, (c.lo.along a : K) ≤ v.along a ∧ v.along a ≤ (c.hi.along a : K)
/-- The square of the distance to the farthest point of the cell. -/
def Cell.far (c : Cell) (p : P) : Int :=
  let m (a : Axis) : Int := max ((p.along a - c.lo.along a) * (p.along a - c.lo.along a)) ((p.along a - c.hi.along a) * (p.along a - c.hi.along a))
  m .x + m .y + m .z
def Cell.wider (c : Cell) (w : Int) : Cell := ⟨⟨c.lo.x - w, c.lo.y - w, c.lo.z - w⟩, ⟨c.hi.x + w, c.hi.y + w, c.hi.z + w⟩⟩
/-- What two boxes share. -/
def Cell.within (c d : Cell) : Cell := ⟨⟨max c.lo.x d.lo.x, max c.lo.y d.lo.y, max c.lo.z d.lo.z⟩, ⟨min c.hi.x d.hi.x, min c.hi.y d.hi.y, min c.hi.z d.hi.z⟩⟩
/-- Seen across `n`, all of it lies between the two. -/
def Cell.ends (c : Cell) (n : P) : I :=
  ⟨min (n.x * c.lo.x) (n.x * c.hi.x) + min (n.y * c.lo.y) (n.y * c.hi.y) + min (n.z * c.lo.z) (n.z * c.hi.z),
   max (n.x * c.lo.x) (n.x * c.hi.x) + max (n.y * c.lo.y) (n.y * c.hi.y) + max (n.z * c.lo.z) (n.z * c.hi.z)⟩
/-- A kilometre each way. -/
def everywhere : Cell := ⟨⟨-274877906944, -274877906944, -274877906944⟩, ⟨274877906944, 274877906944, 274877906944⟩⟩

/-! ## What the formula is in a cell -/
/-- A tick is `2⁻¹⁸` mm, and `2¹⁴` parts of a number. -/
def Cell.box (c : Cell) (sliders : Box) : Box :=
  #[⟨c.lo.x * 16384, c.hi.x * 16384⟩, ⟨c.lo.y * 16384, c.hi.y * 16384⟩, ⟨c.lo.z * 16384, c.hi.z * 16384⟩] ++ sliders
/-- As the formula sees a place that is given in ticks, at a position of the sliders. -/
def seenAt [Number K] (v : V K) (s : Nat → K) : Nat → K
  | 0 => v.x * (((262144 : Int) : K))⁻¹
  | 1 => v.y * (((262144 : Int) : K))⁻¹
  | 2 => v.z * (((262144 : Int) : K))⁻¹
  | i + 3 => s i
/-- What the formula fills, in ticks, as far as a kilometre away. -/
def Model.shape [Curves K] (m : Model) (s : Nat → K) (v : V K) : Prop := everywhere.holds v ∧ m.full (seenAt v s)
/-- `one`: all of it is material, or all of it is air. `sheet`: `n` times a place in parts tells; below `low` is material, above
`high` is air. -/
inductive Form
  | one (full : Bool)
  | sheet (n : P) (low high : Int)
  | unknown
deriving Repr, Inhabited
def isAbove : Option Sloped → Bool | some r => decide (0 < r.range.lo) | none => false
def Model.form (m : Model) (b : Box) : Form :=
  let mid := Middle.new b
  let both := (F.max m.edge.form m.field).slope b mid
  if isAbove (m.edge.form.slope b mid) || isAbove (m.field.slope b mid) || isAbove both then .one false else
  match both with
  | none => .unknown
  | some r => if r.range.hi < 0 then .one true else
    .sheet r.n (r.n.dot mid.at' - r.rest.hi * one) (r.n.dot mid.at' - r.rest.lo * one)
def Form.side : Form → Option Bool | .one s => some s | _ => none

/-- As a place in ticks is seen across `n`, in parts. -/
def past [Number K] (n : P) (v : V K) : K := dotV n.v v * ((16384 : Int) : K)

/-! ## What a triangle has of a cell -/
def tall (n a b c : P) : I := ⟨min (min (n.dot a) (n.dot b)) (n.dot c), max (max (n.dot a) (n.dot b)) (n.dot c)⟩
/-- As much of `flat` as `n` has, in parts of `2⁻²⁰`. -/
def shareOf (n flat : P) : Int := (n.dot flat * 1048576) / flat.dot flat
/-- Seen across `n`, what a triangle has of a cell lies between the two: what its corners say, and what its own plane says, which
is about across `flat`. -/
def across (n a b c flat : P) (z : Cell) : I :=
  let own := tall n a b c; let k := shareOf n flat
  if flat = ⟨0, 0, 0⟩ ∨ 1099511627776 < size k then own else
  let e := z.ends ⟨n.x * 1048576 - k * flat.x, n.y * 1048576 - k * flat.y, n.z * 1048576 - k * flat.z⟩
  let t := tall flat a b c
  ⟨max own.lo ((least2 k t + e.lo) / 1048576), min own.hi (up (most2 k t + e.hi) 1048576)⟩

/-! ## Why it is right -/
section
variable [Number K]
theorem cell_has (c : Cell) (p : P) (h : c.has p = true) : c.holds (p.v : V K) := by
  simp only [Cell.has, Bool.and_eq_true, decide_eq_true_eq] at h
  obtain ⟨⟨⟨⟨⟨h1, h2⟩, h3⟩, h4⟩, h5⟩, h6⟩ := h
  intro a; cases a
  · exact ⟨cast_le h1, cast_le h2⟩
  · exact ⟨cast_le h3, cast_le h4⟩
  · exact ⟨cast_le h5, cast_le h6⟩
theorem cell_grown (c : Cell) (v : V K) (h : c.holds v) : c.grown.inside v := by
  have o := OrderedRing.zero_lt_one (R := K)
  have x := h .x; have y := h .y; have z := h .z
  simp only [P.along, V.along] at x y z
  refine ⟨fun _ => ?_, fun _ => ?_, fun _ => ?_, fun k => by cases k⟩ <;> simp only [Cell.grown, cast_add, cast_sub, cast_one] <;> constructor <;> grind
theorem put_along (p : P) (a b : Axis) (k : Int) : (p.put a k).along b = if b = a then k else p.along b := by cases a <;> cases b <;> rfl
theorem below_holds (c : Cell) (a : Axis) (k : Int) (v : V K) (h : c.holds v) (g : v.along a ≤ (k : K)) : (c.below a k).holds v := by
  intro b; refine ⟨(h b).1, ?_⟩
  simp only [Cell.below, put_along]; split
  · rename_i e; subst e
    rcases Int.le_total k (c.hi.along b) with q | q
    · rw [Int.min_eq_left q]; exact g
    · rw [Int.min_eq_right q]; exact (h b).2
  · exact (h b).2
theorem above_holds (c : Cell) (a : Axis) (k : Int) (v : V K) (h : c.holds v) (g : (k : K) ≤ v.along a) : (c.above a k).holds v := by
  intro b; refine ⟨?_, (h b).2⟩
  simp only [Cell.above, put_along]; split
  · rename_i e; subst e
    rcases Int.le_total k (c.lo.along b) with q | q
    · rw [Int.max_eq_right q]; exact (h b).1
    · rw [Int.max_eq_left q]; exact g
  · exact (h b).1
/-- One cell is no larger than the other. -/
def Cell.under (c d : Cell) : Prop := ∀ a, d.lo.along a ≤ c.lo.along a ∧ c.hi.along a ≤ d.hi.along a
theorem below_under (c : Cell) (a : Axis) (k : Int) : (c.below a k).under c := by
  intro b; refine ⟨Int.le_refl _, ?_⟩; simp only [Cell.below, put_along]; split
  · rename_i e; subst e; exact Int.min_le_right _ _
  · exact Int.le_refl _
theorem above_under (c : Cell) (a : Axis) (k : Int) : (c.above a k).under c := by
  intro b; refine ⟨?_, Int.le_refl _⟩; simp only [Cell.above, put_along]; split
  · rename_i e; subst e; exact Int.le_max_right _ _
  · exact Int.le_refl _
theorem grown_under {c d : Cell} (h : c.under d) (v : V K) (g : c.grown.inside v) : d.grown.inside v := by
  obtain ⟨g1, g2, g3, _⟩ := g
  have x := h .x; have y := h .y; have z := h .z
  simp only [P.along] at x y z
  have g1 := g1 rfl; have g2 := g2 rfl; have g3 := g3 rfl
  simp only [Cell.grown, cast_add, cast_sub, cast_one] at g1 g2 g3
  have := cast_le (K := K) x.1; have := cast_le (K := K) x.2; have := cast_le (K := K) y.1; have := cast_le (K := K) y.2
  have := cast_le (K := K) z.1; have := cast_le (K := K) z.2
  refine ⟨fun _ => ?_, fun _ => ?_, fun _ => ?_, fun k => by cases k⟩ <;> simp only [Cell.grown, cast_add, cast_sub, cast_one] <;> constructor <;> grind
/-- No point of the cell is farther from the place than that. -/
theorem far_holds (c : Cell) (p : P) (v : V K) (h : c.holds v) : dist v p.v ≤ (c.far p : K) := by
  have one : ∀ a : Axis, (v.along a - (p.along a : K)) * (v.along a - (p.along a : K)) ≤
      ((max ((p.along a - c.lo.along a) * (p.along a - c.lo.along a)) ((p.along a - c.hi.along a) * (p.along a - c.hi.along a)) : Int) : K) := by
    intro a
    have k1 := cast_le (K := K) (Int.le_max_left ((p.along a - c.lo.along a) * (p.along a - c.lo.along a)) ((p.along a - c.hi.along a) * (p.along a - c.hi.along a)))
    have k2 := cast_le (K := K) (Int.le_max_right ((p.along a - c.lo.along a) * (p.along a - c.lo.along a)) ((p.along a - c.hi.along a) * (p.along a - c.hi.along a)))
    simp only [cast_mul, cast_sub] at k1 k2
    have b := h a
    generalize v.along a = x at *; generalize (p.along a : K) = q at *
    by_cases s : x ≤ q
    · have := sq_le (show 0 ≤ q - x by grind) (show q - x ≤ q - (c.lo.along a : K) by grind); grind
    · have := sq_le (show 0 ≤ x - q by grind) (show x - q ≤ (c.hi.along a : K) - q by grind); grind
  have x := one .x; have y := one .y; have z := one .z
  simp only [Cell.far, cast_add]; simp only [dist, P.v]; simp only [V.along, P.along] at x y z ⊢; grind
theorem wider_holds (c : Cell) (w : Int) (v u : V K) (h : c.holds v) (d : ∀ a, -(w : K) ≤ u.along a - v.along a ∧ u.along a - v.along a ≤ (w : K)) : (c.wider w).holds u := by
  intro a; have h := h a; have d := d a
  cases a <;> simp only [Cell.wider, P.along, V.along, cast_add, cast_sub] at * <;> constructor <;> grind
theorem wider_under (c : Cell) {w : Int} (h : 0 ≤ w) : c.under (c.wider w) := by
  intro a; cases a <;> simp only [Cell.wider, P.along] <;> omega
theorem has_under {c d : Cell} (h1 : d.has c.lo = true) (h2 : d.has c.hi = true) : c.under d := by
  simp only [Cell.has, Bool.and_eq_true, decide_eq_true_eq] at h1 h2
  intro a; cases a <;> simp only [P.along] <;> omega
theorem under_holds' {c d : Cell} (u : c.under d) {v : V K} (h : c.holds v) : d.holds v := by
  intro a; have h := h a; have := cast_le (K := K) (u a).1; have := cast_le (K := K) (u a).2; constructor <;> grind
theorem within_left (c d : Cell) : (c.within d).under c := by
  intro a; cases a <;> simp only [Cell.within, P.along] <;> omega
theorem within_right (c d : Cell) : (c.within d).under d := by
  intro a; cases a <;> simp only [Cell.within, P.along] <;> omega
theorem under_trans {c d e : Cell} (h : c.under d) (g : d.under e) : c.under e := by
  intro a; have := h a; have := g a; omega
theorem grown_wider (c : Cell) (v : V K) (h : c.grown.inside v) : (c.wider 1).holds v := by
  obtain ⟨g1, g2, g3, _⟩ := h
  have g1 := g1 rfl; have g2 := g2 rfl; have g3 := g3 rfl
  simp only [Cell.grown] at g1 g2 g3
  intro a; cases a <;> simp only [Cell.wider, P.along, V.along] <;> constructor <;> grind
theorem one_end (n l h : Int) (x : K) (a : (l : K) ≤ x) (b : x ≤ (h : K)) : ((min (n * l) (n * h) : Int) : K) ≤ (n : K) * x ∧ (n : K) * x ≤ ((max (n * l) (n * h) : Int) : K) := by
  have m := cast_min (K := K) (n * l) (n * h); have x' := cast_max (K := K) (n * l) (n * h)
  simp only [cast_mul] at m x'
  have := line_low a b (y := (n : K)) (m := ((min (n * l) (n * h) : Int) : K)) (by grind) (by grind)
  have := line_high a b (y := (n : K)) (m := ((max (n * l) (n * h) : Int) : K)) (by grind) (by grind)
  grind
theorem ends_holds (c : Cell) (n : P) (v : V K) (h : c.holds v) : ((c.ends n).lo : K) ≤ dotV n.v v ∧ dotV n.v v ≤ ((c.ends n).hi : K) := by
  have x := one_end n.x c.lo.x c.hi.x v.x (h .x).1 (h .x).2
  have y := one_end n.y c.lo.y c.hi.y v.y (h .y).1 (h .y).2
  have z := one_end n.z c.lo.z c.hi.z v.z (h .z).1 (h .z).2
  simp only [Cell.ends, cast_add, dotV, P.v]; constructor <;> grind
theorem neg_dot (n v : V K) : dotV (V.plus ⟨0, 0, 0⟩ (-1) n) v = -dotV n v := by simp only [dotV, V.plus]; grind
theorem tall_holds (n a b c : P) (p : V K) (f : onFace (a.from ⟨0, 0, 0⟩) (b.from ⟨0, 0, 0⟩) (c.from ⟨0, 0, 0⟩) p) :
    ((tall n a b c).lo : K) ≤ dotV n.v p ∧ dotV n.v p ≤ ((tall n a b c).hi : K) := by
  have l : ∀ q : Int, q = n.dot a ∨ q = n.dot b ∨ q = n.dot c → (tall n a b c).lo ≤ q ∧ q ≤ (tall n a b c).hi := by intro q h; simp only [tall]; omega
  have ha := l _ (.inl rfl); have hb := l _ (.inr (.inl rfl)); have hc := l _ (.inr (.inr rfl))
  constructor
  · refine face_beyond n.v _ a b c p f ?_ ?_ ?_ <;> rw [dot_v] <;> exact cast_le (by omega)
  · have := face_beyond (V.plus ⟨0, 0, 0⟩ (-1) n.v) (-((tall n a b c).hi : K)) a b c p f
      (by rw [neg_dot, dot_v]; have := cast_le (K := K) ha.2; grind) (by rw [neg_dot, dot_v]; have := cast_le (K := K) hb.2; grind)
      (by rw [neg_dot, dot_v]; have := cast_le (K := K) hc.2; grind)
    rw [neg_dot] at this; grind
/-- **Between these two lies what the triangle has of the cell.** -/
theorem across_holds (n a b c flat : P) (z : Cell) (p : V K) (hp : z.holds p) (f : onFace (a.from ⟨0, 0, 0⟩) (b.from ⟨0, 0, 0⟩) (c.from ⟨0, 0, 0⟩) p) :
    ((across n a b c flat z).lo : K) ≤ dotV n.v p ∧ dotV n.v p ≤ ((across n a b c flat z).hi : K) := by
  have own := tall_holds n a b c p f
  unfold across; simp only; split
  · exact own
  generalize shareOf n flat = k
  generalize hl : (⟨n.x * 1048576 - k * flat.x, n.y * 1048576 - k * flat.y, n.z * 1048576 - k * flat.z⟩ : P) = left
  have t := tall_holds flat a b c p f
  have o := one_cast_pos (K := K)
  have e := ends_holds z left p hp
  have t := least2_le k (r := tall flat a b c) (z := dotV flat.v p) (t := 1) (by grind) (by grind) (by have := OrderedRing.zero_lt_one (R := K); grind)
  have split' : dotV n.v p * ((1048576 : Int) : K) = (k : K) * dotV flat.v p + dotV left.v p := by
    subst hl; simp only [dotV, P.v, cast_sub, cast_mul]; grind
  have dn := down_le (K := K) (least2 k (tall flat a b c) + (z.ends left).lo) (show 0 < (1048576 : Int) by decide)
  have u := le_up (K := K) (most2 k (tall flat a b c) + (z.ends left).hi) (show 0 < (1048576 : Int) by decide)
  have pos := cast_pos (K := K) (show 0 < (1048576 : Int) by decide)
  rw [cast_add] at dn u
  have lo : ((((least2 k (tall flat a b c) + (z.ends left).lo) / 1048576 : Int)) : K) ≤ dotV n.v p := le_of_mul pos (by rw [split']; grind)
  have hi : dotV n.v p ≤ ((up (most2 k (tall flat a b c) + (z.ends left).hi) 1048576 : Int) : K) := le_of_mul pos (by rw [split']; grind)
  constructor
  · rcases Int.le_total (tall n a b c).lo ((least2 k (tall flat a b c) + (z.ends left).lo) / 1048576) with q | q
    · rw [Int.max_eq_right q]; exact lo
    · rw [Int.max_eq_left q]; exact own.1
  · rcases Int.le_total (tall n a b c).hi (up (most2 k (tall flat a b c) + (z.ends left).hi) 1048576) with q | q
    · rw [Int.min_eq_left q]; exact own.2
    · rw [Int.min_eq_right q]; exact hi
/-- A place that a fair ray leaves is on no triangle. -/
theorem fair_off (m : Mesh) (d p : V K) (h : m.fair d p) : ¬ m.skin p := by
  intro ⟨f, hf, s, t, u, s0, t0, u0, one, e⟩
  obtain ⟨h1, h2, h3, h4⟩ := h f hf
  generalize m.corner f.1 = a at *; generalize m.corner f.2.1 = b at *; generalize m.corner f.2.2 = c at *
  have ex : p.x = s * (a.x - 0) + t * (b.x - 0) + u * (c.x - 0) := by rw [e]; simp only [P.from]
  have ey : p.y = s * (a.y - 0) + t * (b.y - 0) + u * (c.y - 0) := by rw [e]; simp only [P.from]
  have ez : p.z = s * (a.z - 0) + t * (b.z - 0) + u * (c.z - 0) := by rw [e]; simp only [P.from]
  have zx : s * (a.from p).x + t * (b.from p).x + u * (c.from p).x = 0 := by simp only [P.from]; have : u = 1 - s - t := by grind
                                                                             subst this; grind
  have zy : s * (a.from p).y + t * (b.from p).y + u * (c.from p).y = 0 := by simp only [P.from]; have : u = 1 - s - t := by grind
                                                                             subst this; grind
  have zz : s * (a.from p).z + t * (b.from p).z + u * (c.from p).z = 0 := by simp only [P.from]; have : u = 1 - s - t := by grind
                                                                             subst this; grind
  clear e ex ey ez
  generalize a.from p = A at *; generalize b.from p = B at *; generalize c.from p = C at *
  have k1 : s * detV d A B = u * detV d B C := by
    simp only [detV]
    have x : s * A.x = -(t * B.x) - u * C.x := by grind
    have y : s * A.y = -(t * B.y) - u * C.y := by grind
    have z : s * A.z = -(t * B.z) - u * C.z := by grind
    grind
  have k2 : t * detV d B C = s * detV d C A := by
    simp only [detV]
    have x : t * B.x = -(s * A.x) - u * C.x := by grind
    have y : t * B.y = -(s * A.y) - u * C.y := by grind
    have z : t * B.z = -(s * A.z) - u * C.z := by grind
    grind
  have k3 : s * detV A B C = 0 ∧ t * detV A B C = 0 ∧ u * detV A B C = 0 := by
    simp only [detV]
    refine ⟨?_, ?_, ?_⟩
    · have x : s * A.x = -(t * B.x) - u * C.x := by grind
      have y : s * A.y = -(t * B.y) - u * C.y := by grind
      have z : s * A.z = -(t * B.z) - u * C.z := by grind
      grind
    · have x : t * B.x = -(s * A.x) - u * C.x := by grind
      have y : t * B.y = -(s * A.y) - u * C.y := by grind
      have z : t * B.z = -(s * A.z) - u * C.z := by grind
      grind
    · have x : u * C.x = -(s * A.x) - t * B.x := by grind
      have y : u * C.y = -(s * A.y) - t * B.y := by grind
      have z : u * C.z = -(s * A.z) - t * B.z := by grind
      grind
  have flat : detV A B C = 0 := by have : detV A B C = (s + t + u) * detV A B C := by rw [one]; grind
                                   grind
  have h4 := h4 flat
  generalize detV d A B = x at *; generalize detV d B C = y at *; generalize detV d C A = z at *
  have zero : ∀ q r : K, q * r = 0 → r ≠ 0 → q = 0 := fun q r h n => by have := Field.mul_inv_cancel n; grind
  have one' := OrderedRing.zero_lt_one (R := K)
  have s1 : 0 < s := by
    by_cases q : s = 0
    · have := zero u y (by grind) h2; have := zero t y (by grind) h2; grind
    · grind
  have u1 : 0 < u := by
    by_cases q : u = 0
    · exact absurd (zero s x (by grind) h1) (by grind)
    · grind
  have t1 : 0 < t := by
    by_cases q : t = 0
    · exact absurd (zero s z (by grind) h3) (by grind)
    · grind
  by_cases yp : 0 < y
  · have a1 := times_pos u1 yp; have a2 := times_pos t1 yp
    refine h4.1 ⟨?_, yp, ?_⟩
    · by_cases q : 0 < x
      · exact q
      · have := times_nonneg (show 0 ≤ s by grind) (show 0 ≤ -x by grind); grind
    · by_cases q : 0 < z
      · exact q
      · have := times_nonneg (show 0 ≤ s by grind) (show 0 ≤ -z by grind); grind
  · have a1 := times_pos u1 (show 0 < -y by grind); have a2 := times_pos t1 (show 0 < -y by grind)
    refine h4.2 ⟨?_, by grind, ?_⟩
    · by_cases q : x < 0
      · exact q
      · have := times_nonneg (show 0 ≤ s by grind) (show 0 ≤ x by grind); grind
    · by_cases q : z < 0
      · exact q
      · have := times_nonneg (show 0 ≤ s by grind) (show 0 ≤ z by grind); grind
/-- Where such a sum has the sign that it has at `p`. -/
theorem open_sign (w p : V K) (k : K) (g : V K → K) (h : ∀ q, g q = k + dotV w q) : Open (fun q => (0 < g p → 0 < g q) ∧ (g p < 0 → g q < 0)) := by
  refine (((open_half w (-k)).given (0 < g p)).both ((open_half (V.plus ⟨0, 0, 0⟩ (-1) w) k).given (g p < 0))).same fun q => ?_
  rw [h q, neg_dot]
  exact ⟨fun a => ⟨fun b => by have := a.1 b; grind, fun b => by have := a.2 b; grind⟩, fun a => ⟨fun b => by have := a.1 b; grind, fun b => by have := a.2 b; grind⟩⟩
/-- What is without dents for each of several things is so for all of them. -/
theorem open_all {A : Type} (l : List A) (R : A → V K → Prop) (h : ∀ a ∈ l, Open (R a)) : Open (fun q => ∀ a ∈ l, R a q) := by
  induction l with
  | nil => exact ⟨fun _ _ _ _ _ _ _ a h => absurd h List.not_mem_nil, fun _ _ _ => ⟨1, OrderedRing.zero_lt_one, fun _ _ _ a h => absurd h List.not_mem_nil⟩⟩
  | cons a l ih =>
    refine ((h a List.mem_cons_self).both (ih fun b hb => h b (List.mem_cons_of_mem _ hb))).same fun q => ⟨fun h => ⟨h a List.mem_cons_self, fun b hb => h b (List.mem_cons_of_mem _ hb)⟩, fun h b hb => ?_⟩
    rcases List.mem_cons.1 hb with rfl | hb
    · exact h.1
    · exact h.2 b hb
def crossV (a b : V K) : V K := ⟨a.y*b.z - a.z*b.y, a.z*b.x - a.x*b.z, a.x*b.y - a.y*b.x⟩
/-- One fair ray that is not left more often than it is entered shows that a point is air. -/
theorem fair_air (m : Mesh) (hm : m.closed = true) (d p : V K) (f : m.fair d p) (n : m.winds d p ≤ 0) : ¬ m.solid p := by
  let same (g : V K → K) (q : V K) : Prop := (0 < g p → 0 < g q) ∧ (g p < 0 → g q < 0)
  let side (a b : P) (q : V K) : K := detV d (a.from q) (b.from q)
  let all (a b c : P) (q : V K) : K := detV (a.from q) (b.from q) (c.from q)
  let R (f : Face) (q : V K) : Prop := (same (side (m.corner f.1) (m.corner f.2.1)) q ∧ same (side (m.corner f.2.1) (m.corner f.2.2)) q) ∧
    (same (side (m.corner f.2.2) (m.corner f.1)) q ∧ same (all (m.corner f.1) (m.corner f.2.1) (m.corner f.2.2)) q)
  have os : ∀ a b : P, Open (same (side a b)) := fun a b =>
    open_sign (crossV d (V.plus b.v (-1) a.v)) p (detV d a.v b.v) (side a b) fun q => by simp only [side, detV, crossV, dotV, V.plus, P.from, P.v]; grind
  have oa : ∀ a b c : P, Open (same (all a b c)) := fun a b c =>
    open_sign (V.plus ⟨0, 0, 0⟩ (-1) (crossV (V.plus b.v (-1) a.v) (V.plus c.v (-1) a.v))) p (detV a.v b.v c.v) (all a b c) fun q => by
      simp only [all, detV, crossV, dotV, V.plus, P.from, P.v]; grind
  have o : Open (fun q => ∀ f ∈ m.faces, R f q) := open_all m.faces R fun f _ => ((os _ _).both (os _ _)).both ((os _ _).both (oa _ _ _))
  have self : ∀ g, same g p := fun g => ⟨id, id⟩
  have here : ∀ f ∈ m.faces, R f p := fun _ _ => ⟨⟨self _, self _⟩, self _, self _⟩
  refine air m hm _ o (fun q hq => fair_off m d q fun f' hf => ?_) p d here f n p here
  obtain ⟨⟨a1, a2⟩, a3, a4⟩ := hq f' hf
  obtain ⟨h1, h2, h3, h4⟩ := f f' hf
  simp only [same, side, all] at a1 a2 a3 a4
  generalize detV d ((m.corner f'.1).from p) ((m.corner f'.2.1).from p) = x at *
  generalize detV d ((m.corner f'.2.1).from p) ((m.corner f'.2.2).from p) = y at *
  generalize detV d ((m.corner f'.2.2).from p) ((m.corner f'.1).from p) = z at *
  generalize detV ((m.corner f'.1).from p) ((m.corner f'.2.1).from p) ((m.corner f'.2.2).from p) = w at *
  unfold fairFace
  generalize detV d ((m.corner f'.1).from q) ((m.corner f'.2.1).from q) = x' at *
  generalize detV d ((m.corner f'.2.1).from q) ((m.corner f'.2.2).from q) = y' at *
  generalize detV d ((m.corner f'.2.2).from q) ((m.corner f'.1).from q) = z' at *
  generalize detV ((m.corner f'.1).from q) ((m.corner f'.2.1).from q) ((m.corner f'.2.2).from q) = w' at *
  refine ⟨?_, ?_, ?_, fun e => ?_⟩
  · grind
  · grind
  · grind
  · have : w = 0 := by grind
    have := h4 this
    grind
end

section
variable [Curves K]
theorem parts_of (x : K) : x * (((262144 : Int) : K))⁻¹ * (one : K) = x * ((16384 : Int) : K) := by
  have p := cast_pos (K := K) (show 0 < (262144 : Int) by decide)
  have e : (one : K) = ((262144 : Int) : K) * ((16384 : Int) : K) := by rw [← cast_mul]; rfl
  rw [e]; have := Field.mul_inv_cancel (show ((262144 : Int) : K) ≠ 0 by grind); grind
theorem box_holds (c : Cell) (sliders : Box) (v : V K) (s : Nat → K) (h : c.holds v) (g : sliders.holds s) : (c.box sliders).holds (seenAt v s) := by
  have side : ∀ (l h : Int) (x : K), (l : K) ≤ x → x ≤ (h : K) → I.holds ⟨l * 16384, h * 16384⟩ (x * (((262144 : Int) : K))⁻¹) := by
    intro l h x a b
    have p := cast_pos (K := K) (show 0 < (16384 : Int) by decide)
    constructor <;> rw [parts_of] <;> simp only [cast_mul]
    · have := OrderedRing.mul_nonneg (show 0 ≤ x - l by grind) (show 0 ≤ ((16384 : Int) : K) by grind); grind
    · have := OrderedRing.mul_nonneg (show 0 ≤ (h : K) - x by grind) (show 0 ≤ ((16384 : Int) : K) by grind); grind
  have x := h .x; have y := h .y; have z := h .z
  intro i
  rw [show c.box sliders = [⟨c.lo.x * 16384, c.hi.x * 16384⟩, ⟨c.lo.y * 16384, c.hi.y * 16384⟩, ⟨c.lo.z * 16384, c.hi.z * 16384⟩].toArray ++ sliders from rfl, at_three]
  match i with
  | 0 => exact side _ _ _ x.1 x.2
  | 1 => exact side _ _ _ y.1 y.2
  | 2 => exact side _ _ _ z.1 z.2
  | i + 3 => exact g i
/-- **What is said of the formula is so.** -/
theorem form_holds (m : Model) (c : Cell) (sliders : Box) (v : V K) (s : Nat → K) (hv : c.holds v) (hs : sliders.holds s) :
    match m.form (c.box sliders) with
    | .one true => m.full (seenAt v s)
    | .one false => ¬ m.full (seenAt v s)
    | .sheet n low high => (past n v < (low : K) → m.full (seenAt v s)) ∧ ((high : K) < past n v → ¬ m.full (seenAt v s))
    | .unknown => True := by
  have o := one_cast_pos (K := K)
  have hb := box_holds c sliders v s hv hs
  generalize c.box sliders = b at *
  generalize hp : seenAt v s = p at *
  have hm := new_holds b p hb
  have sl := fun e : F => e.slope_holds b (Middle.new b) (new_good b) p hb hm
  generalize hq : Middle.new b = mid at *
  have over : ∀ e : F, isAbove (e.slope b mid) = true → 0 < e.eval p := by
    intro e h; unfold isAbove at h; split at h
    · rename_i r hr
      have a := (sl e r hr).2.1.1; have := cast_lt (K := K) (of_decide_eq_true h); rw [cast_zero] at this
      by_cases c : 0 < e.eval p
      · exact c
      · have := times_nonneg (show 0 ≤ -e.eval p by grind) (show 0 ≤ (one : K) by grind); grind
    · cases h
  generalize hf : m.form b = f
  unfold Model.form at hf; simp only [hq] at hf
  split at hf
  · subst hf; rename_i h; simp only [Bool.or_eq_true] at h
    intro ⟨a, _, c⟩
    rcases h with (h | h) | h
    · have := over _ h; grind
    · have := over _ h; grind
    · have := over _ h; simp only [F.eval] at this
      have := (greater_le (m.edge.form.eval p) (m.field.eval p)).2 ⟨a, c⟩; grind
  · split at hf
    · subst hf; trivial
    · rename_i r hr
      obtain ⟨⟨_, k⟩, z⟩ := sl _ r hr
      have full : (F.max m.edge.form m.field).eval p < 0 → m.full p := fun h => by
        have := (greater_le (m.edge.form.eval p) (m.field.eval p)).1 (by simp only [F.eval] at h; grind)
        exact ⟨this.1, k, this.2⟩
      have air : 0 < (F.max m.edge.form m.field).eval p → ¬ m.full p := fun h ⟨a, _, c⟩ => by
        have := (greater_le (m.edge.form.eval p) (m.field.eval p)).2 ⟨a, c⟩; simp only [F.eval] at h; grind
      generalize (F.max m.edge.form m.field).eval p = x at *
      split at hf <;> subst hf
      · rename_i neg
        refine full ?_
        have := z.1.2; have := cast_lt (K := K) neg; rw [cast_zero] at this
        by_cases c : x < 0
        · exact c
        · have := times_nonneg (show 0 ≤ x by grind) (show 0 ≤ (one : K) by grind); grind
      · have way : dotK r.n (mid.way p) = past r.n v - ((r.n.dot mid.at' : Int) : K) := by
          subst hp
          simp only [dotK, Middle.way, seenAt, parts_of, past, dotV, P.dot, P.v, cast_add, cast_mul]; grind
        have two := times_pos o o
        obtain ⟨_, z1, z2⟩ := z
        rw [way] at z1 z2
        simp only [cast_sub, cast_mul]
        constructor
        · intro h; refine full ?_
          by_cases c : x < 0
          · exact c
          · have := times_nonneg (show 0 ≤ x by grind) (show 0 ≤ (one : K) * (one : K) by grind); grind
        · intro h; refine air ?_
          by_cases c : 0 < x
          · exact c
          · have := times_nonneg (show 0 ≤ -x by grind) (show 0 ≤ (one : K) * (one : K) by grind); grind
end

/-! ## It fits in 128 bits -/
/-- With slopes up to 2⁶², places up to 2³⁸ ticks and a tick more, and triangles' own directions up to 2²⁶, no sum of `across` or of
what a sheet needs is longer. -/
theorem across_fits (n a flat c : P) (k : Int) (hn : n.under (2^62)) (ha : a.under (2^38)) (hf : flat.under (2^26)) (hc : c.under (2^39)) (k0 : -(2^40) ≤ k) (k1 : k ≤ 2^40) :
    (-(2^102) ≤ n.dot a ∧ n.dot a ≤ 2^102) ∧ (-(2^110) ≤ n.dot flat * 2^20 ∧ n.dot flat * 2^20 ≤ 2^110) ∧ (-(2^106) ≤ k * flat.dot a ∧ k * flat.dot a ≤ 2^106) ∧
    (-(2^124) ≤ (n.x * 2^20 - k * flat.x) * c.x + (n.y * 2^20 - k * flat.y) * c.y + (n.z * 2^20 - k * flat.z) * c.z ∧
      (n.x * 2^20 - k * flat.x) * c.x + (n.y * 2^20 - k * flat.y) * c.y + (n.z * 2^20 - k * flat.z) * c.z ≤ 2^124) ∧ n.dot n ≤ 2^126 := by
  obtain ⟨n1, n2, n3, n4, n5, n6⟩ := hn; obtain ⟨a1, a2, a3, a4, a5, a6⟩ := ha
  obtain ⟨f1, f2, f3, f4, f5, f6⟩ := hf; obtain ⟨c1, c2, c3, c4, c5, c6⟩ := hc
  have p1 := fits_mul n1 n2 a1 a2; have p2 := fits_mul n3 n4 a3 a4; have p3 := fits_mul n5 n6 a5 a6
  have q1 := fits_mul n1 n2 f1 f2; have q2 := fits_mul n3 n4 f3 f4; have q3 := fits_mul n5 n6 f5 f6
  have r1 := fits_mul f1 f2 a1 a2; have r2 := fits_mul f3 f4 a3 a4; have r3 := fits_mul f5 f6 a5 a6
  have s1 := fits_mul n1 n2 n1 n2; have s2 := fits_mul n3 n4 n3 n4; have s3 := fits_mul n5 n6 n5 n6
  have t1 := fits_mul k0 k1 f1 f2; have t2 := fits_mul k0 k1 f3 f4; have t3 := fits_mul k0 k1 f5 f6
  have w := fits_mul (a := k) (b := flat.dot a) (m := 2^40) (n := 2^66) (by omega) k1 (by simp only [P.dot]; omega) (by simp only [P.dot]; omega)
  have u1 := fits_mul (a := n.x * 2^20 - k * flat.x) (b := c.x) (m := 2^83) (n := 2^39) (by omega) (by omega) c1 c2
  have u2 := fits_mul (a := n.y * 2^20 - k * flat.y) (b := c.y) (m := 2^83) (n := 2^39) (by omega) (by omega) c3 c4
  have u3 := fits_mul (a := n.z * 2^20 - k * flat.z) (b := c.z) (m := 2^83) (n := 2^39) (by omega) (by omega) c5 c6
  refine ⟨by simp only [P.dot]; omega, by simp only [P.dot]; omega, by omega, by omega, by simp only [P.dot]; omega⟩
end Geo
#print axioms Geo.cell_has
#print axioms Geo.cell_grown
#print axioms Geo.put_along
#print axioms Geo.below_holds
#print axioms Geo.above_holds
#print axioms Geo.below_under
#print axioms Geo.above_under
#print axioms Geo.grown_under
#print axioms Geo.far_holds
#print axioms Geo.wider_holds
#print axioms Geo.wider_under
#print axioms Geo.has_under
#print axioms Geo.under_holds'
#print axioms Geo.within_left
#print axioms Geo.within_right
#print axioms Geo.under_trans
#print axioms Geo.grown_wider
#print axioms Geo.one_end
#print axioms Geo.ends_holds
#print axioms Geo.neg_dot
#print axioms Geo.tall_holds
#print axioms Geo.across_holds
#print axioms Geo.fair_off
#print axioms Geo.open_sign
#print axioms Geo.open_all
#print axioms Geo.fair_air
#print axioms Geo.parts_of
#print axioms Geo.box_holds
#print axioms Geo.form_holds
#print axioms Geo.across_fits
