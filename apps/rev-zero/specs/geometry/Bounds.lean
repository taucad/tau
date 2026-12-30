import Curves
/-!
Bounds of a formula over a box, in whole numbers of 2^-32.

A formula of a `.field` file holds more than lengths: slopes, counts, waves. So a bound is a whole number of 2^-32 of
whatever the step gives. `none` means that nothing is known, also when the step may have no value. The Rust in
`core/src/claims/bounds.rs` does the same steps, and a corpus compares the two.
-/
namespace Geo
open Lean Grind
attribute [local instance] Ring.intCast
variable {K : Type}

/-- How many parts one is divided into. -/
abbrev one : Int := 4294967296
/-- The value lies between the two numbers of parts. -/
def I.holds [Number K] (i : I) (x : K) : Prop := (i.lo : K) ≤ x * (one : K) ∧ x * (one : K) ≤ (i.hi : K)
def Box.holds [Number K] (b : Box) (p : Nat → K) : Prop := ∀ i, (b.at i).holds (p i)

/-- Numbers beyond this are given up on, so that the Rust never overflows. -/
def most62 : Int := 4611686018427387904
def fit (i : I) : Option I := if -most62 ≤ i.lo ∧ i.lo ≤ i.hi ∧ i.hi ≤ most62 then some i else none

/-- The whole number at or above `a / b`. -/
def up (a b : Int) : Int := -((-a) / b)

/-! ## The steps -/
def addB (a b : I) : I := ⟨a.lo + b.lo, a.hi + b.hi⟩
def subB (a b : I) : I := ⟨a.lo - b.hi, a.hi - b.lo⟩
def negB (a : I) : I := ⟨-a.hi, -a.lo⟩
def minB (a b : I) : I := ⟨Min.min a.lo b.lo, Min.min a.hi b.hi⟩
def maxB (a b : I) : I := ⟨Max.max a.lo b.lo, Max.max a.hi b.hi⟩
def hull (a b : I) : I := ⟨Min.min a.lo b.lo, Max.max a.hi b.hi⟩
def mulB (a b : I) : I :=
  let p := a.lo * b.lo; let q := a.lo * b.hi; let r := a.hi * b.lo; let s := a.hi * b.hi
  ⟨Min.min (Min.min p q) (Min.min r s) / one, up (Max.max (Max.max p q) (Max.max r s)) one⟩
/-- A number times itself, which is never below zero. -/
def squareB (a : I) : I := ⟨(least a * least a : Int) / one, up (most a * most a : Int) one⟩
/-- Divided by a whole number above zero. -/
def partB (a : I) (n : Int) : I := ⟨a.lo / n, up a.hi n⟩
def overB (a b : I) : I :=
  ⟨if 0 ≤ a.lo then a.lo * one / b.hi else a.lo * one / b.lo, if 0 ≤ a.hi then up (a.hi * one) b.lo else up (a.hi * one) b.hi⟩
def divB (a b : I) : Option I :=
  if 0 < b.lo then some (overB a b) else if b.hi < 0 then some (overB (negB a) (negB b)) else none
/-- The whole root at or above. That of a square is itself, so what just touches still counts. -/
def rootUp (v : Nat) : Int := if v.sqrt * v.sqrt = v then v.sqrt else v.sqrt + 1
def sqrtB (a : I) : Option I :=
  if 0 ≤ a.lo then some ⟨(a.lo * one).toNat.sqrt, rootUp (a.hi * one).toNat⟩ else none
def floorB (a : I) : I := ⟨a.lo / one * one, a.hi / one * one⟩
def leB (a b : I) : I := if a.hi ≤ b.lo then ⟨one, one⟩ else if b.hi < a.lo then ⟨0, 0⟩ else ⟨0, one⟩

/-! ## Why they are right -/
section
variable [Number K]
theorem one_cast_pos : (0 : K) < (one : K) := cast_pos (by decide)
theorem fit_some {i j : I} (h : fit i = some j) : i = j := by unfold fit at h; split at h <;> simp_all
theorem fit_order {i j : I} (h : fit i = some j) : j.lo ≤ j.hi := by
  unfold fit at h; split at h
  · cases h; rename_i q; exact q.2.1
  · cases h
/-- Rounding a quotient down never lands above it. -/
theorem down_le (a : Int) {b : Int} (h : 0 < b) : ((a / b : Int) : K) * (b : K) ≤ (a : K) := by
  rw [← cast_mul]; exact cast_le (Int.ediv_mul_le a (by omega))
theorem le_up (a : Int) {b : Int} (h : 0 < b) : (a : K) ≤ ((up a b : Int) : K) * (b : K) := by
  have := down_le (K := K) (-a) h; unfold up; rw [cast_neg] at *; grind

theorem addB_holds {a b : I} {x y : K} (h : a.holds x) (g : b.holds y) : (addB a b).holds (x + y) := by
  simp only [I.holds, addB, cast_add] at *; grind
theorem subB_holds {a b : I} {x y : K} (h : a.holds x) (g : b.holds y) : (subB a b).holds (x - y) := by
  simp only [I.holds, subB, cast_sub] at *; grind
theorem negB_holds {a : I} {x : K} (h : a.holds x) : (negB a).holds (-x) := by
  simp only [I.holds, negB, cast_neg] at *; grind
theorem scaleB_holds (n : Int) {i : I} {x : K} (h : i.holds x) : (scaleI n i).holds ((n : K) * x) := by
  have := scaleI_sound (K := K) n (i := i) (x := x * (one : K)) h
  simp only [I.has, I.holds] at *; grind
theorem minB_holds {a b : I} {x y : K} (h : a.holds x) (g : b.holds y) : (minB a b).holds (lesser x y) := by
  have := min_sound (K := K) (a := a) (b := b) h g
  have e : lesser (x * (one : K)) (y * (one : K)) = lesser x y * (one : K) := by
    have p := one_cast_pos (K := K); simp only [lesser]
    by_cases q : x ≤ y
    · rw [ite_eq_left q, ite_eq_left (times_le (by grind) q)]
    · rw [ite_eq_right q, ite_eq_right (fun c => q (le_of_mul p c))]
  rw [e] at this; exact this
theorem maxB_holds {a b : I} {x y : K} (h : a.holds x) (g : b.holds y) : (maxB a b).holds (greater x y) := by
  have := max_sound (K := K) (a := a) (b := b) h g
  have e : greater (x * (one : K)) (y * (one : K)) = greater x y * (one : K) := by
    have p := one_cast_pos (K := K); simp only [greater]
    by_cases q : x ≤ y
    · rw [ite_eq_left q, ite_eq_left (times_le (by grind) q)]
    · rw [ite_eq_right q, ite_eq_right (fun c => q (le_of_mul p c))]
  rw [e] at this; exact this
theorem hull_left {a : I} (b : I) {x : K} (h : a.holds x) : (hull a b).holds x := by
  have := cast_min (K := K) a.lo b.lo; have := cast_max (K := K) a.hi b.hi
  simp only [I.holds, hull] at *; grind
theorem hull_right (a : I) {b : I} {x : K} (h : b.holds x) : (hull a b).holds x := by
  have := cast_min (K := K) a.lo b.lo; have := cast_max (K := K) a.hi b.hi
  simp only [I.holds, hull] at *; grind

/-- On a line between two ends, a product with a fixed number lies between the products at the ends. -/
theorem line_low {l h x y m : K} (h1 : l ≤ x) (h2 : x ≤ h) (a : m ≤ l * y) (b : m ≤ h * y) : m ≤ x * y := by
  by_cases q : 0 ≤ y
  · have := times_le q h1; grind
  · have := times_le (show 0 ≤ -y by grind) h2; grind
theorem line_high {l h x y m : K} (h1 : l ≤ x) (h2 : x ≤ h) (a : l * y ≤ m) (b : h * y ≤ m) : x * y ≤ m := by
  by_cases q : 0 ≤ y
  · have := times_le q h2; grind
  · have := times_le (show 0 ≤ -y by grind) h1; grind
theorem rounded {lo hi : Int} {z : K} (h : (lo : K) ≤ z * (one : K)) (g : z * (one : K) ≤ (hi : K)) :
    ((lo / one : Int) : K) ≤ z ∧ z ≤ ((up hi one : Int) : K) := by
  have p := one_cast_pos (K := K)
  have d := down_le (K := K) lo (b := one) (by decide); have u := le_up (K := K) hi (b := one) (by decide)
  exact ⟨le_of_mul p (by grind), le_of_mul p (by grind)⟩
theorem mulB_holds {a b : I} {x y : K} (h : a.holds x) (g : b.holds y) : (mulB a b).holds (x * y) := by
  obtain ⟨h1, h2⟩ := h; obtain ⟨g1, g2⟩ := g
  have e : x * y * (one : K) * (one : K) = (x * (one : K)) * (y * (one : K)) := by grind
  generalize x * (one : K) = X at *; generalize y * (one : K) = Y at *
  let m := Min.min (Min.min (a.lo * b.lo) (a.lo * b.hi)) (Min.min (a.hi * b.lo) (a.hi * b.hi))
  let n := Max.max (Max.max (a.lo * b.lo) (a.lo * b.hi)) (Max.max (a.hi * b.lo) (a.hi * b.hi))
  have q : ∀ u v : Int, m ≤ u * v → u * v ≤ n → (m : K) ≤ (v : K) * (u : K) ∧ (v : K) * (u : K) ≤ (n : K) := by
    intro u v h g; have h := cast_le (K := K) h; have g := cast_le (K := K) g; rw [cast_mul] at h g; grind
  have q1 := q a.lo b.lo (by simp only [m]; omega) (by simp only [n]; omega)
  have q2 := q a.lo b.hi (by simp only [m]; omega) (by simp only [n]; omega)
  have q3 := q a.hi b.lo (by simp only [m]; omega) (by simp only [n]; omega)
  have q4 := q a.hi b.hi (by simp only [m]; omega) (by simp only [n]; omega)
  have l1 := line_low g1 g2 q1.1 q2.1; have l2 := line_low g1 g2 q3.1 q4.1
  have u1 := line_high g1 g2 q1.2 q2.2; have u2 := line_high g1 g2 q3.2 q4.2
  have l := line_low h1 h2 (m := (m : K)) (y := Y) (by grind) (by grind)
  have u := line_high h1 h2 (m := (n : K)) (y := Y) (by grind) (by grind)
  exact rounded (by rw [e]; exact l) (by rw [e]; exact u)
theorem squareB_holds {a : I} {x : K} (h : a.holds x) : (squareB a).holds (x * x) := by
  have l := least_le (K := K) (i := a) (x := x * (one : K)) h; have m := le_most (K := K) (i := a) (x := x * (one : K)) h
  exact rounded (by rw [cast_mul]; grind) (by rw [cast_mul]; grind)
theorem partB_holds {a : I} {n : Int} (p : 0 < n) {x : K} (h : a.holds x) : (partB a n).holds (x / (n : K)) := by
  have c := cast_pos (K := K) p
  have e : x / (n : K) * (one : K) * (n : K) = x * (one : K) := by grind
  have d := down_le (K := K) a.lo p; have u := le_up (K := K) a.hi p
  exact ⟨le_of_mul c (by simp only [partB]; rw [e]; have := h.1; grind), le_of_mul c (by simp only [partB]; rw [e]; have := h.2; grind)⟩

theorem overB_holds {a b : I} (p : 0 < b.lo) (o : b.lo ≤ b.hi) {x y : K} (h : a.holds x) (g : b.holds y) :
    0 < y ∧ (overB a b).holds (x / y) := by
  have s := one_cast_pos (K := K)
  obtain ⟨h1, h2⟩ := h; obtain ⟨g1, g2⟩ := g
  have bl := cast_pos (K := K) p; have bh := cast_pos (K := K) (show 0 < b.hi by omega)
  have y0 : 0 < y := by
    by_cases q : 0 < y
    · exact q
    · have := times_le (K := K) (show 0 ≤ (one : K) by grind) (show y ≤ 0 by grind); grind
  have e : x / y * (one : K) * (y * (one : K)) = x * (one : K) * (one : K) := by grind
  have yp : 0 < y * (one : K) := times_pos y0 s
  refine ⟨y0, le_of_mul yp ?_, le_of_mul yp ?_⟩ <;> rw [e] <;> simp only [overB]
  · have t := times_le (show 0 ≤ (one : K) by grind) h1
    split
    · rename_i q
      have d := down_le (K := K) (a.lo * one) (b := b.hi) (by omega)
      have z := cast_le (K := K) (Int.ediv_nonneg (Int.mul_nonneg q (show (0:Int) ≤ one by decide)) (show 0 ≤ b.hi by omega)); rw [cast_zero] at z
      have := times_le z g2; rw [cast_mul] at d; grind
    · rename_i q
      have d := down_le (K := K) (a.lo * one) (b := b.lo) p
      have n : a.lo * one / b.lo ≤ 0 := Int.le_of_lt (Int.ediv_neg_of_neg_of_pos (Int.mul_neg_of_neg_of_pos (by omega) (by decide)) p)
      have z := cast_le (K := K) n; rw [cast_zero] at z
      have := times_le (show 0 ≤ -((a.lo * one / b.lo : Int) : K) by grind) g1; rw [cast_mul] at d; grind
  · have t := times_le (show 0 ≤ (one : K) by grind) h2
    split
    · rename_i q
      have d := le_up (K := K) (a.hi * one) (b := b.lo) p
      have n : 0 ≤ up (a.hi * one) b.lo := by
        have : -(a.hi * one) / b.lo ≤ 0 := by
          rcases Int.lt_or_eq_of_le q with q | q
          · exact Int.le_of_lt (Int.ediv_neg_of_neg_of_pos (by have := Int.mul_pos q (show (0:Int) < one by decide); omega) p)
          · rw [← q]; simp
        unfold up; omega
      have z := cast_le (K := K) n; rw [cast_zero] at z
      have := times_le z g1; rw [cast_mul] at d; grind
    · rename_i q
      have d := le_up (K := K) (a.hi * one) (b := b.hi) (by omega)
      have n : up (a.hi * one) b.hi ≤ 0 := by
        have : 0 ≤ -(a.hi * one) / b.hi := Int.ediv_nonneg (by have := Int.mul_neg_of_neg_of_pos (show a.hi < 0 by omega) (show (0:Int) < one by decide); omega) (by omega)
        unfold up; omega
      have z := cast_le (K := K) n; rw [cast_zero] at z
      have := times_le (show 0 ≤ -((up (a.hi * one) b.hi : Int) : K) by grind) g2; rw [cast_mul] at d; grind
theorem divB_holds {a b r : I} (o : b.lo ≤ b.hi) (d : divB a b = some r) {x y : K} (h : a.holds x) (g : b.holds y) :
    y ≠ 0 ∧ r.holds (x / y) := by
  unfold divB at d; split at d
  · rename_i p; cases d; have := overB_holds p o h g; exact ⟨by grind, this.2⟩
  · split at d
    · rename_i p; cases d
      have := overB_holds (a := negB a) (b := negB b) (by simp only [negB]; omega) (by simp only [negB]; omega) (negB_holds h) (negB_holds g)
      have e : -x / -y = x / y := by grind
      rw [e] at this; exact ⟨by grind, this.2⟩
    · cases d
theorem rootUp_most (v : Nat) : 0 ≤ rootUp v ∧ (v : Int) ≤ rootUp v * rootUp v := by
  unfold rootUp; split
  · rename_i h; exact ⟨by omega, by rw [← Int.natCast_mul, h]; exact Int.le_refl _⟩
  · exact ⟨by omega, by exact_mod_cast Nat.le_of_lt (Nat.lt_succ_sqrt v)⟩
theorem sqrtB_holds {a r : I} (d : sqrtB a = some r) (o : a.lo ≤ a.hi) {x : K} (h : a.holds x) : 0 ≤ x ∧ r.holds (Number.sqrt x) := by
  have s := one_cast_pos (K := K)
  unfold sqrtB at d; split at d
  · rename_i q; cases d
    have z := cast_le (K := K) q; rw [cast_zero] at z
    have x0 : 0 ≤ x := le_of_mul s (by have := h.1; grind)
    refine ⟨x0, ?_⟩
    have r := Number.sqrt_sq x x0; have r0 := Number.sqrt_nonneg x
    generalize Number.sqrt x = w at *
    have w0 := times_nonneg r0 (show 0 ≤ (one : K) by grind)
    have t1 := times_le (show 0 ≤ (one : K) by grind) h.1; have t2 := times_le (show 0 ≤ (one : K) by grind) h.2
    have e : w * (one : K) * (w * (one : K)) = x * (one : K) * (one : K) := by rw [← r]; grind
    have n1 : ((a.lo * one).toNat : Int) = a.lo * one := Int.toNat_of_nonneg (Int.mul_nonneg q (by decide))
    have n2 : ((a.hi * one).toNat : Int) = a.hi * one := Int.toNat_of_nonneg (Int.mul_nonneg (by omega) (by decide))
    constructor <;> simp only
    · apply le_of_sq_le w0; rw [e]
      have q := Nat.sqrt_le (a.lo * one).toNat
      have q' : ((a.lo * one).toNat.sqrt : Int) * ((a.lo * one).toNat.sqrt : Int) ≤ a.lo * one := by rw [← n1]; exact_mod_cast q
      have := cast_le (K := K) q'; rw [cast_mul, cast_mul] at this; grind
    · have ⟨p, q'⟩ := rootUp_most (a.hi * one).toNat
      have p' := cast_le (K := K) p; rw [cast_zero] at p'
      apply le_of_sq_le p'; rw [e]
      rw [n2] at q'
      have := cast_le (K := K) q'; rw [cast_mul, cast_mul] at this; grind
  · cases d
open Classical in
theorem leB_holds {a b : I} {x y : K} (h : a.holds x) (g : b.holds y) : (leB a b).holds (if x ≤ y then (1 : K) else 0) := by
  have s := one_cast_pos (K := K)
  have z : ((0 : Int) : K) = 0 := cast_zero
  unfold leB; split
  · rename_i q; have := cast_le (K := K) q
    rw [ite_eq_left (le_of_mul s (by have := h.2; have := g.1; grind))]; simp only [I.holds]; grind
  · split
    · rename_i q; have := cast_lt (K := K) q
      rw [ite_eq_right (fun c => by have := times_le (show 0 ≤ (one : K) by grind) c; have := h.1; have := g.2; grind)]
      simp only [I.holds]; grind
    · split <;> simp only [I.holds] <;> grind
end

theorem floorB_holds [Curves K] {a : I} {x : K} (h : a.holds x) : (floorB a).holds ((Curves.floor x : Int) : K) := by
  have s := one_cast_pos (K := K)
  have f1 := Curves.floor_le x; have f2 := Curves.lt_floor x
  have o : (0 : Int) < one := by decide
  have l : a.lo / one ≤ Curves.floor x := by
    have d := down_le (K := K) a.lo o
    have : ((a.lo / one : Int) : K) ≤ x := le_of_mul s (by have := h.1; grind)
    have := lt_of_cast (K := K) (a := a.lo / one) (b := Curves.floor x + 1) (by rw [cast_add, cast_one]; grind)
    omega
  have u : Curves.floor x ≤ a.hi / one := by
    have : ((Curves.floor x * one : Int) : K) ≤ (a.hi : K) := by
      rw [cast_mul]; have := times_le (show 0 ≤ (one : K) by grind) f1; have := h.2; grind
    apply (Int.le_ediv_iff_mul_le o).2
    rcases Int.lt_or_le a.hi (Curves.floor x * one) with q | q
    · have := cast_lt (K := K) q; grind
    · exact q
  constructor <;> simp only [floorB] <;> rw [cast_mul]
  · exact times_le (by grind) (cast_le l)
  · exact times_le (by grind) (cast_le u)
end Geo
#print axioms Geo.one_cast_pos
#print axioms Geo.fit_some
#print axioms Geo.fit_order
#print axioms Geo.down_le
#print axioms Geo.le_up
#print axioms Geo.addB_holds
#print axioms Geo.subB_holds
#print axioms Geo.negB_holds
#print axioms Geo.scaleB_holds
#print axioms Geo.minB_holds
#print axioms Geo.maxB_holds
#print axioms Geo.hull_left
#print axioms Geo.hull_right
#print axioms Geo.line_low
#print axioms Geo.line_high
#print axioms Geo.rounded
#print axioms Geo.mulB_holds
#print axioms Geo.squareB_holds
#print axioms Geo.partB_holds
#print axioms Geo.overB_holds
#print axioms Geo.divB_holds
#print axioms Geo.rootUp_most
#print axioms Geo.sqrtB_holds
#print axioms Geo.leB_holds
#print axioms Geo.floorB_holds
