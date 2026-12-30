import Claims
/-! Numbers with a unit: what a formula measures, bounds on it, targets worked back and
limits that depend on one another. Core Lean only; true for any ordered field with roots. -/
namespace Geo
open Lean Grind Field.NormNum
attribute [local instance] Ring.intCast Semiring.natCast
variable {K : Type} [Number K]

/-! ## What a number measures -/
/-- Powers of length, mass, time and angle. A count or a ratio has none. -/
structure Dim where
  l : Int := 0
  m : Int := 0
  t : Int := 0
  a : Int := 0
deriving DecidableEq, Repr, Inhabited
def Dim.mul (x y : Dim) : Dim := ⟨x.l + y.l, x.m + y.m, x.t + y.t, x.a + y.a⟩
def Dim.inv (x : Dim) : Dim := ⟨-x.l, -x.m, -x.t, -x.a⟩

/-- A formula over the settings. Every written number carries what it measures. -/
inductive F
  | par (i : Nat) | lit (q : Rat) (d : Dim)
  | add (a b : F) | sub (a b : F) | mul (a b : F)
deriving DecidableEq, Repr, Inhabited

/-- What a formula measures, or nothing if it adds things that do not go together. -/
def F.typ (Γ : Nat → Dim) : F → Option Dim
  | .par i => some (Γ i) | .lit _ d => some d
  | .add a b | .sub a b => match a.typ Γ, b.typ Γ with
    | some x, some y => if x = y then some x else none
    | _, _ => none
  | .mul a b => match a.typ Γ, b.typ Γ with
    | some x, some y => some (x.mul y)
    | _, _ => none

noncomputable def F.eval (p : Nat → K) : F → K
  | .par i => p i | .lit q _ => ofRat q
  | .add a b => a.eval p + b.eval p | .sub a b => a.eval p - b.eval p | .mul a b => a.eval p * b.eval p

/-- How many new units go into one old unit, for each of the four. -/
structure Units (K : Type) [Number K] where
  l : K
  m : K
  t : K
  a : K
  hl : 0 < l
  hm : 0 < m
  ht : 0 < t
  ha : 0 < a
noncomputable def Units.of (s : Units K) (d : Dim) : K := s.l ^ d.l * s.m ^ d.m * s.t ^ d.t * s.a ^ d.a
/-- The same formula read in other units: written numbers are converted, and nothing else is. -/
noncomputable def F.evalIn (s : Units K) (p : Nat → K) : F → K
  | .par i => p i | .lit q d => s.of d * ofRat q
  | .add a b => a.evalIn s p + b.evalIn s p | .sub a b => a.evalIn s p - b.evalIn s p
  | .mul a b => a.evalIn s p * b.evalIn s p

theorem of_mul (s : Units K) (x y : Dim) : s.of (x.mul y) = s.of x * s.of y := by
  have h1 := s.hl; have h2 := s.hm; have h3 := s.ht; have h4 := s.ha
  simp only [Units.of, Dim.mul]
  rw [Field.zpow_add (by grind), Field.zpow_add (by grind), Field.zpow_add (by grind), Field.zpow_add (by grind)]; grind
theorem npow_pos {x : K} (h : 0 < x) (n : Nat) : 0 < x ^ n := by
  induction n with
  | zero => rw [Semiring.pow_zero]; exact OrderedRing.zero_lt_one
  | succ n ih => rw [Semiring.pow_succ]; exact OrderedRing.mul_pos ih h
theorem zpow_pos {x : K} (h : 0 < x) (n : Int) : 0 < x ^ n := by
  match n with
  | (n : Nat) => rw [Field.zpow_natCast]; exact npow_pos h n
  | .negSucc n =>
    rw [Int.negSucc_eq, Field.zpow_neg, Field.IsOrdered.inv_pos_iff]
    have := npow_pos h (n + 1); rw [← Field.zpow_natCast] at this; exact this
theorem of_pos (s : Units K) (d : Dim) : 0 < s.of d :=
  OrderedRing.mul_pos (OrderedRing.mul_pos (OrderedRing.mul_pos (zpow_pos s.hl _) (zpow_pos s.hm _)) (zpow_pos s.ht _)) (zpow_pos s.ha _)

/-- **A formula that passes the unit check scales as its dimension says.** -/
theorem homogeneous (Γ : Nat → Dim) (s : Units K) (p q : Nat → K) (h : ∀ i, q i = s.of (Γ i) * p i) (f : F) :
    ∀ d, f.typ Γ = some d → f.evalIn s q = s.of d * f.eval p := by
  induction f with
  | par i => intro d e; simp only [F.typ, Option.some.injEq] at e; subst e; exact h i
  | lit q d => intro d' e; simp only [F.typ, Option.some.injEq] at e; subst e; rfl
  | add a b ha hb | sub a b ha hb =>
    intro d e
    simp only [F.typ] at e
    split at e
    · rename_i x y hx hy
      split at e
      · rename_i xy; subst xy; simp only [Option.some.injEq] at e; subst e
        simp only [F.evalIn, F.eval, ha _ hx, hb _ hy]; grind
      · cases e
    · cases e
  | mul a b ha hb =>
    intro d e
    simp only [F.typ] at e
    split at e
    · rename_i x y hx hy
      simp only [Option.some.injEq] at e; subst e
      simp only [F.evalIn, F.eval, ha _ hx, hb _ hy, of_mul]; grind
    · cases e

/-- Only the unit of length changes. -/
noncomputable def lengthOnly (k : K) (h : 0 < k) : Units K :=
  ⟨k, 1, 1, 1, h, OrderedRing.zero_lt_one, OrderedRing.zero_lt_one, OrderedRing.zero_lt_one⟩
theorem one_npow (n : Nat) : (1 : K) ^ n = 1 := by
  induction n with
  | zero => exact Semiring.pow_zero _
  | succ n ih => rw [Semiring.pow_succ, ih]; grind
theorem one_zpow (n : Int) : (1 : K) ^ n = 1 := by
  match n with
  | (n : Nat) => rw [Field.zpow_natCast]; exact one_npow n
  | .negSucc n =>
    have e : (1 : K) ^ ((n + 1 : Nat) : Int) = 1 := by rw [Field.zpow_natCast]; exact one_npow _
    have e' : (1 : K) ^ ((n : Int) + 1) = 1 := e
    rw [Int.negSucc_eq, Field.zpow_neg, e', Field.inv_one]
/-- Scaling the unit of length by `k` scales a value of length to the power `n` by `k ^ n`. -/
theorem length_scales (Γ : Nat → Dim) (k : K) (hk : 0 < k) (p q : Nat → K)
    (h : ∀ i, q i = k ^ (Γ i).l * p i) (f : F) (d : Dim) (e : f.typ Γ = some d) :
    f.evalIn (lengthOnly k hk) q = k ^ d.l * f.eval p := by
  have := homogeneous Γ (lengthOnly k hk) p q
    (fun i => by simp only [Units.of, lengthOnly, one_zpow, h i]; grind) f d e
  rw [this]; simp only [Units.of, lengthOnly, one_zpow]; grind
/-- **Whether a claim is true does not depend on the units it is shown in.** -/
theorem truth_ignores_units (Γ : Nat → Dim) (s : Units K) (p q : Nat → K) (h : ∀ i, q i = s.of (Γ i) * p i)
    (a b : F) (d : Dim) (ha : a.typ Γ = some d) (hb : b.typ Γ = some d) :
    (a.evalIn s q ≤ b.evalIn s q ↔ a.eval p ≤ b.eval p) ∧ (a.evalIn s q = b.evalIn s q ↔ a.eval p = b.eval p) := by
  have z := of_pos s d
  rw [homogeneous Γ s p q h a d ha, homogeneous Γ s p q h b d hb]
  refine ⟨Field.IsOrdered.mul_le_mul_iff_of_pos_left z, ?_, fun h => by rw [h]⟩
  intro h
  have h1 := (Field.IsOrdered.mul_le_mul_iff_of_pos_left (a := a.eval p) (b := b.eval p) z).1 (by grind)
  have h2 := (Field.IsOrdered.mul_le_mul_iff_of_pos_left (a := b.eval p) (b := a.eval p) z).1 (by grind)
  grind
/-- Why the check has to refuse: "a length is at most an angle" is true in one unit and false in another. -/
theorem mixed_depends_on_units : ∃ (s : Units K) (p q : Nat → K),
    (∀ i, q i = s.of (if i = 0 then ⟨1,0,0,0⟩ else ⟨0,0,0,1⟩) * p i) ∧
    (F.par 0).eval p ≤ (F.par 1).eval p ∧ ¬ (F.par 0).evalIn s q ≤ (F.par 1).evalIn s q := by
  have one := OrderedRing.zero_lt_one (R := K)
  refine ⟨lengthOnly (1 + 1) (by grind), fun _ => 1, fun i => if i = 0 then 1 + 1 else 1, ?_, ?_, ?_⟩
  · intro i
    by_cases c : i = 0
    · simp only [c, Units.of, lengthOnly, one_zpow, ite_true, Field.zpow_one]; grind
    · simp only [c, Units.of, lengthOnly, one_zpow, ite_false, Field.zpow_zero]; grind
  · simp only [F.eval]; grind
  · simp only [F.evalIn]; simp; grind

/-! ## Exact fractions -/
theorem rat_le {a b : Rat} (h : a ≤ b) : (ofRat a : K) ≤ ofRat b := by
  have e : (ofRat (b - a) : K) = ofRat b - ofRat a := ofRat_sub b a
  have n : 0 ≤ (b - a).num := Rat.num_nonneg.2 ((Rat.le_iff_sub_nonneg a b).1 h)
  have n' := cast_le (K := K) n; rw [cast_zero] at n'
  have d := cast_le (K := K) (show (1:Int) ≤ ((b - a).den : Int) by have := (b - a).den_pos; omega)
  rw [cast_one, Ring.intCast_natCast] at d
  have one := OrderedRing.zero_lt_one (R := K)
  have i : 0 < (((b - a).den : Nat) : K)⁻¹ := Field.IsOrdered.inv_pos_iff.2 (by grind)
  have := OrderedRing.mul_nonneg n' (show 0 ≤ (((b - a).den : Nat) : K)⁻¹ by grind)
  rw [← Field.div_eq_mul_inv] at this; simp only [ofRat] at *; grind
theorem rat_int (n : Int) : (ofRat (n : Rat) : K) = (n : K) := by
  simp only [ofRat, Rat.num_intCast, Rat.den_intCast]; rw [Semiring.natCast_one]; grind
theorem rat_zero : (ofRat 0 : K) = 0 := by have := rat_int (K := K) 0; rw [cast_zero] at this; exact this
theorem rat_one : (ofRat 1 : K) = 1 := by have := rat_int (K := K) 1; rw [cast_one] at this; exact this
theorem rat_lt {a b : Rat} (h : a < b) : (ofRat a : K) < ofRat b := by
  have l := rat_le (K := K) (Rat.le_of_lt h)
  have p : 0 < b - a := (Rat.lt_iff_sub_pos a b).1 h
  have e : (ofRat ((b - a) * (b - a)⁻¹) : K) = ofRat (b - a) * ofRat ((b - a)⁻¹) := ofRat_mul _ _
  rw [Rat.mul_inv_cancel _ (by intro c; rw [c] at p; exact absurd p (by decide)), rat_one, ofRat_sub] at e
  have one := OrderedRing.zero_lt_one (R := K)
  have : ¬ (ofRat b : K) - ofRat a = 0 := by intro c; rw [c] at e; grind
  grind

/-! ## Equal parts cancel here too: a formula as a sum of products -/
abbrev Poly := List (List Nat × Rat)
def insVar (i : Nat) : List Nat → List Nat
  | [] => [i]
  | j :: r => if i ≤ j then i :: j :: r else j :: insVar i r
def mulVars : List Nat → List Nat → List Nat
  | [], r => r
  | i :: l, r => insVar i (mulVars l r)
def insMono (v : List Nat) (q : Rat) : Poly → Poly
  | [] => [(v, q)]
  | (w, r) :: t => if v = w then (if q + r = 0 then t else (v, q + r) :: t) else (w, r) :: insMono v q t
def addPoly : Poly → Poly → Poly
  | [], r => r
  | (v, q) :: l, r => addPoly l (insMono v q r)
def mulMono (v : List Nat) (q : Rat) : Poly → Poly
  | [] => []
  | (w, r) :: t => insMono (mulVars v w) (q * r) (mulMono v q t)
def mulPoly : Poly → Poly → Poly
  | [], _ => []
  | (v, q) :: l, r => addPoly (mulMono v q r) (mulPoly l r)
def F.poly : F → Poly
  | .par i => [([i], 1)] | .lit q _ => [([], q)]
  | .add a b => addPoly a.poly b.poly
  | .sub a b => addPoly a.poly (mulMono [] (-1) b.poly)
  | .mul a b => mulPoly a.poly b.poly
noncomputable def varsE (p : Nat → K) : List Nat → K
  | [] => 1
  | i :: r => p i * varsE p r
noncomputable def polyE (p : Nat → K) : Poly → K
  | [] => 0
  | (v, q) :: r => ofRat q * varsE p v + polyE p r
theorem insVar_eval (p : Nat → K) (i r) : varsE p (insVar i r) = p i * varsE p r := by
  induction r with
  | nil => rfl
  | cons j r ih => simp only [insVar]; split <;> simp only [varsE, ih]; grind
theorem mulVars_eval (p : Nat → K) (l r) : varsE p (mulVars l r) = varsE p l * varsE p r := by
  induction l with
  | nil => simp only [mulVars, varsE]; grind
  | cons i l ih => simp only [mulVars, insVar_eval, ih, varsE]; grind
theorem insMono_eval (p : Nat → K) (v q r) : polyE p (insMono v q r) = ofRat q * varsE p v + polyE p r := by
  induction r with
  | nil => rfl
  | cons t r ih =>
    obtain ⟨w, s⟩ := t; simp only [insMono]; split
    · rename_i h; subst h
      have e : (ofRat (q + s) : K) = ofRat q + ofRat s := ofRat_add q s
      split
      · rename_i z; rw [z, rat_zero] at e; simp only [polyE]; grind
      · simp only [polyE]; grind
    · simp only [polyE, ih]; grind
theorem addPoly_eval (p : Nat → K) (l) : ∀ r, polyE p (addPoly l r) = polyE p l + polyE p r := by
  induction l with
  | nil => intro r; simp only [addPoly, polyE]; grind
  | cons t l ih => intro r; obtain ⟨v, q⟩ := t; simp only [addPoly, ih, insMono_eval, polyE]; grind
theorem mulMono_eval (p : Nat → K) (v q r) : polyE p (mulMono v q r) = ofRat q * varsE p v * polyE p r := by
  induction r with
  | nil => simp only [mulMono, polyE]; grind
  | cons t r ih =>
    obtain ⟨w, s⟩ := t
    have e : (ofRat (q * s) : K) = ofRat q * ofRat s := ofRat_mul q s
    simp only [mulMono, insMono_eval, mulVars_eval, ih, polyE]; grind
theorem mulPoly_eval (p : Nat → K) (l r) : polyE p (mulPoly l r) = polyE p l * polyE p r := by
  induction l with
  | nil => simp only [mulPoly, polyE]; grind
  | cons t l ih => obtain ⟨v, q⟩ := t; simp only [mulPoly, addPoly_eval, mulMono_eval, ih, polyE]; grind
theorem poly_eval (p : Nat → K) (f : F) : polyE p f.poly = f.eval p := by
  induction f with
  | par i => simp only [F.poly, polyE, varsE, F.eval, rat_one]; grind
  | lit q d => simp only [F.poly, polyE, varsE, F.eval]; grind
  | add a b ha hb => simp only [F.poly, addPoly_eval, ha, hb, F.eval]
  | sub a b ha hb =>
    have e : (ofRat (-1) : K) = - ofRat 1 := ofRat_neg 1
    simp only [F.poly, addPoly_eval, mulMono_eval, ha, hb, F.eval, varsE, e, rat_one]; grind
  | mul a b ha hb => simp only [F.poly, mulPoly_eval, ha, hb, F.eval]

/-! ## Bounds, with exact fractions -/
structure J where
  lo : Rat
  hi : Rat
deriving Repr, Inhabited, DecidableEq
def J.has (i : J) (x : K) : Prop := ofRat i.lo ≤ x ∧ x ≤ ofRat i.hi
def J.add (a b : J) : J := ⟨a.lo + b.lo, a.hi + b.hi⟩
def J.sub (a b : J) : J := ⟨a.lo - b.hi, a.hi - b.lo⟩
def low (a b : Rat) : Rat := if a ≤ b then a else b
def high (a b : Rat) : Rat := if a ≤ b then b else a
def J.mul (a b : J) : J :=
  ⟨low (low (a.lo*b.lo) (a.lo*b.hi)) (low (a.hi*b.lo) (a.hi*b.hi)),
   high (high (a.lo*b.lo) (a.lo*b.hi)) (high (a.hi*b.lo) (a.hi*b.hi))⟩
theorem low_le (a b : Rat) : (ofRat (low a b) : K) ≤ ofRat a ∧ (ofRat (low a b) : K) ≤ ofRat b := by
  unfold low; split
  · rename_i h; have := rat_le (K := K) h; grind
  · rename_i h; have := rat_le (K := K) (Rat.le_of_lt (Rat.not_le.1 h)); grind
theorem le_high (a b : Rat) : (ofRat a : K) ≤ ofRat (high a b) ∧ (ofRat b : K) ≤ ofRat (high a b) := by
  unfold high; split
  · rename_i h; have := rat_le (K := K) h; grind
  · rename_i h; have := rat_le (K := K) (Rat.le_of_lt (Rat.not_le.1 h)); grind
theorem slope_low {x c d y m : K} (h1 : c ≤ y) (h2 : y ≤ d) (a : m ≤ x * c) (b : m ≤ x * d) : m ≤ x * y := by
  by_cases s : 0 ≤ x
  · have := OrderedRing.mul_le_mul_of_nonneg_left h1 s; grind
  · have := OrderedRing.mul_le_mul_of_nonpos_left h2 (show x ≤ 0 by grind); grind
theorem slope_high {x c d y m : K} (h1 : c ≤ y) (h2 : y ≤ d) (a : x * c ≤ m) (b : x * d ≤ m) : x * y ≤ m := by
  have := slope_low (x := -x) (m := -m) h1 h2 (by grind) (by grind); grind
theorem mul_sound {a b : J} {x y : K} (hx : a.has x) (hy : b.has y) : (a.mul b).has (x * y) := by
  obtain ⟨x1, x2⟩ := hx; obtain ⟨y1, y2⟩ := hy
  have e1 : (ofRat (a.lo*b.lo) : K) = _ := ofRat_mul _ _; have e2 : (ofRat (a.lo*b.hi) : K) = _ := ofRat_mul _ _
  have e3 : (ofRat (a.hi*b.lo) : K) = _ := ofRat_mul _ _; have e4 : (ofRat (a.hi*b.hi) : K) = _ := ofRat_mul _ _
  constructor
  · have l1 := low_le (K := K) (a.lo*b.lo) (a.lo*b.hi); have l2 := low_le (K := K) (a.hi*b.lo) (a.hi*b.hi)
    have l3 := low_le (K := K) (low (a.lo*b.lo) (a.lo*b.hi)) (low (a.hi*b.lo) (a.hi*b.hi))
    simp only [J.mul]
    generalize (ofRat (low (low (a.lo*b.lo) (a.lo*b.hi)) (low (a.hi*b.lo) (a.hi*b.hi))) : K) = m at *
    have p1 := slope_low (x := ofRat a.lo) y1 y2 (m := m) (by grind) (by grind)
    have p2 := slope_low (x := ofRat a.hi) y1 y2 (m := m) (by grind) (by grind)
    have := slope_low (x := y) (m := m) x1 x2 (by grind) (by grind); grind
  · have l1 := le_high (K := K) (a.lo*b.lo) (a.lo*b.hi); have l2 := le_high (K := K) (a.hi*b.lo) (a.hi*b.hi)
    have l3 := le_high (K := K) (high (a.lo*b.lo) (a.lo*b.hi)) (high (a.hi*b.lo) (a.hi*b.hi))
    simp only [J.mul]
    generalize (ofRat (high (high (a.lo*b.lo) (a.lo*b.hi)) (high (a.hi*b.lo) (a.hi*b.hi))) : K) = m at *
    have p1 := slope_high (x := ofRat a.lo) y1 y2 (m := m) (by grind) (by grind)
    have p2 := slope_high (x := ofRat a.hi) y1 y2 (m := m) (by grind) (by grind)
    have := slope_high (x := y) (m := m) x1 x2 (by grind) (by grind); grind
theorem add_sound {a b : J} {x y : K} (hx : a.has x) (hy : b.has y) : (a.add b).has (x + y) := by
  have e1 : (ofRat (a.lo+b.lo) : K) = _ := ofRat_add _ _; have e2 : (ofRat (a.hi+b.hi) : K) = _ := ofRat_add _ _
  simp only [J.has, J.add] at *; grind
theorem sub_sound {a b : J} {x y : K} (hx : a.has x) (hy : b.has y) : (a.sub b).has (x - y) := by
  have e1 : (ofRat (a.lo-b.hi) : K) = _ := ofRat_sub _ _; have e2 : (ofRat (a.hi-b.lo) : K) = _ := ofRat_sub _ _
  simp only [J.has, J.sub] at *; grind
theorem point_sound (q : Rat) : (⟨q, q⟩ : J).has (ofRat q : K) := by simp only [J.has]; grind

/-- A setting's range. `whole` settings take whole numbers only. -/
structure Ax where
  lo : Rat
  hi : Rat
  whole : Bool := false
deriving Repr, Inhabited, DecidableEq
abbrev Env := Array Ax
def Env.at (b : Env) (i : Nat) : Ax := b.getD i ⟨0, 0, false⟩
def Ax.has (x : Ax) (v : K) : Prop := (⟨x.lo, x.hi⟩ : J).has v ∧ (x.whole = true → ∃ n : Int, v = (n : K))
def Env.has (b : Env) (p : Nat → K) : Prop := ∀ i, (b.at i).has (p i)

def F.range (b : Env) : F → J
  | .par i => ⟨(b.at i).lo, (b.at i).hi⟩ | .lit q _ => ⟨q, q⟩
  | .add x y => (x.range b).add (y.range b) | .sub x y => (x.range b).sub (y.range b)
  | .mul x y => (x.range b).mul (y.range b)
def varsR (b : Env) : List Nat → J
  | [] => ⟨1, 1⟩
  | i :: r => J.mul ⟨(b.at i).lo, (b.at i).hi⟩ (varsR b r)
def polyR (b : Env) : Poly → J
  | [] => ⟨0, 0⟩
  | (v, q) :: r => (J.mul ⟨q, q⟩ (varsR b v)).add (polyR b r)
theorem F.range_sound (f : F) (b : Env) (p : Nat → K) (h : b.has p) : (f.range b).has (f.eval p) := by
  induction f with
  | par i => exact (h i).1
  | lit q _ => exact point_sound q
  | add _ _ ha hb => exact add_sound ha hb
  | sub _ _ ha hb => exact sub_sound ha hb
  | mul _ _ ha hb => exact mul_sound ha hb
theorem varsR_sound (b : Env) (p : Nat → K) (h : b.has p) (v) : (varsR b v).has (varsE p v) := by
  induction v with
  | nil => have := point_sound (K := K) 1; rw [rat_one] at this; exact this
  | cons i r ih => exact mul_sound (h i).1 ih
theorem polyR_sound (b : Env) (p : Nat → K) (h : b.has p) (f) : (polyR b f).has (polyE p f) := by
  induction f with
  | nil => have := point_sound (K := K) 0; rw [rat_zero] at this; exact this
  | cons t r ih => obtain ⟨v, q⟩ := t; exact add_sound (mul_sound (point_sound q) (varsR_sound b p h v)) ih

/-- The least a formula can be over a box: read as written, or as a sum of products. -/
def F.least (f : F) (b : Env) : Rat := high (f.range b).lo (polyR b f.poly).lo
theorem least_sound (f : F) (b : Env) (p : Nat → K) (h : b.has p) : ofRat (f.least b) ≤ f.eval p := by
  have a := (F.range_sound f b p h).1; have c := (polyR_sound b p h f.poly).1; rw [poly_eval] at c
  unfold F.least high; split <;> assumption

/-! ## Comparisons, given the rules a model states -/
abbrev Rule := F × F
def Rule.ok (r : Rule) (p : Nat → K) : Prop := r.1.eval p ≤ r.2.eval p
inductive Kind | le | lt deriving DecidableEq, Repr
/-- A relation between two formulas. -/
structure Rel where
  kind : Kind
  a : F
  b : F
deriving Repr
def Rel.true (r : Rel) (p : Nat → K) : Prop := match r.kind with
  | .le => r.a.eval p ≤ r.b.eval p | .lt => r.a.eval p < r.b.eval p

def Env.mid (b : Env) (i : Nat) : Rat :=
  let m := ((b.at i).lo + (b.at i).hi) / 2; if (b.at i).whole then (m.floor : Rat) else m
def Env.set (b : Env) (i : Nat) (x : Ax) : Env := b.setIfInBounds i x
def Env.left (b : Env) (i : Nat) : Env := b.set i { b.at i with hi := b.mid i }
/-- For whole numbers the right half starts at the next one, so nothing between them is looked at. -/
def Env.right (b : Env) (i : Nat) : Env :=
  b.set i { b.at i with lo := if (b.at i).whole then b.mid i + 1 else b.mid i }
theorem env_set (b : Env) (i j : Nat) (v : Ax) : (b.set i v).at j = if i = j ∧ j < b.size then v else b.at j := by
  unfold Env.set Env.at; simp only [Array.getD_eq_getD_getElem?, Array.getElem?_setIfInBounds]
  split <;> split <;> simp_all <;> omega
theorem env_has_set {b : Env} {p : Nat → K} {i : Nat} {v : Ax} (h : b.has p) (hv : v.has (p i)) : (b.set i v).has p := by
  intro j; rw [env_set]; split
  · rename_i c; obtain ⟨rfl, _⟩ := c; exact hv
  · exact h j
theorem env_cover (b : Env) (i : Nat) (p : Nat → K) (h : b.has p) : (b.left i).has p ∨ (b.right i).has p := by
  have hi := h i
  by_cases w : (b.at i).whole = true
  · obtain ⟨n, hn⟩ := hi.2 w
    have e : b.mid i = ((((b.at i).lo + (b.at i).hi) / 2).floor : Rat) := by simp only [Env.mid, w, ite_true]
    generalize (((b.at i).lo + (b.at i).hi) / 2).floor = m at e
    rcases Int.le_total n m with q | q
    · left; refine env_has_set h ⟨⟨hi.1.1, ?_⟩, hi.2⟩
      simp only [e, rat_int, hn]; exact cast_le q
    · by_cases q' : n = m
      · left; refine env_has_set h ⟨⟨hi.1.1, ?_⟩, hi.2⟩
        simp only [e, rat_int, hn]; exact cast_le (by omega)
      · right; refine env_has_set h ⟨⟨?_, hi.1.2⟩, hi.2⟩
        have : ((m : Rat) + 1) = ((m + 1 : Int) : Rat) := by rw [Rat.intCast_add]; rfl
        simp only [w, ite_true, e, this, rat_int, hn]; exact cast_le (by omega)
  · rcases Std.IsLinearPreorder.le_total (p i) (ofRat (b.mid i)) with q | q
    · left; exact env_has_set h ⟨⟨hi.1.1, q⟩, hi.2⟩
    · right; refine env_has_set h ⟨⟨?_, hi.1.2⟩, hi.2⟩
      simp only [w]; exact q

/-- One box: the relation holds, or some rule cannot hold there, or the box is empty. -/
def Rel.at (rs : List Rule) (r : Rel) (b : Env) : Bool :=
  (match r.kind with | .le => decide (0 ≤ (F.sub r.b r.a).least b) | .lt => decide (0 < (F.sub r.b r.a).least b))
  || rs.any (fun s => decide (0 < (F.sub s.1 s.2).least b))
  || (List.range b.size).any (fun i => decide ((b.at i).hi < (b.at i).lo))
def Rel.check (rs : List Rule) (r : Rel) : Tree → Env → Bool
  | .leaf, b => r.at rs b
  | .cut i x y, b => r.check rs x (b.left i) && r.check rs y (b.right i)
/-- If the check passes, the relation holds at every setting that obeys the rules. -/
theorem rel_sound (rs : List Rule) (r : Rel) (t : Tree) : ∀ b : Env, r.check rs t b = true →
    ∀ p : Nat → K, b.has p → (∀ s ∈ rs, Rule.ok s p) → r.true p := by
  induction t with
  | leaf =>
    intro b h p hp hs
    simp only [Rel.check, Rel.at, Bool.or_eq_true] at h
    rcases h with (h | h) | h
    · have l := least_sound (F.sub r.b r.a) b p hp; simp only [F.eval] at l
      unfold Rel.true
      cases k : r.kind <;> simp only [k, decide_eq_true_eq] at h ⊢
      · have := rat_le (K := K) h; rw [rat_zero] at this; grind
      · have := rat_lt (K := K) h; rw [rat_zero] at this; grind
    · obtain ⟨s, m, c⟩ := List.any_eq_true.1 h
      have l := least_sound (F.sub s.1 s.2) b p hp; have o := hs s m
      have := rat_lt (K := K) (of_decide_eq_true c); rw [rat_zero] at this
      simp only [F.eval, Rule.ok] at *; grind
    · obtain ⟨i, _, c⟩ := List.any_eq_true.1 h
      have := rat_lt (K := K) (of_decide_eq_true c); have := (hp i).1; simp only [J.has] at *; grind
  | cut i x y hx hy =>
    intro b h p hp hs
    simp only [Rel.check, Bool.and_eq_true] at h
    rcases env_cover b i p hp with q | q
    · exact hx _ h.1 p q hs
    · exact hy _ h.2 p q hs

theorem at_sound {r : Rel} {b : Env} (h : r.at [] b = true) (p : Nat → K) (hp : b.has p) : r.true p :=
  rel_sound [] r .leaf b (by simpa only [Rel.check] using h) p hp (by simp)

/-! ## Proof that a claim is false: one setting, worked out exactly -/
noncomputable def pointOf (s : Array Rat) : Nat → K := fun i => ofRat (s.getD i 0)
def Env.point (s : Array Rat) : Env := s.map fun q => ⟨q, q, false⟩
def Env.holdsPoint (b : Env) (s : Array Rat) : Bool :=
  s.size == b.size && (List.range b.size).all fun i =>
    (b.at i).lo ≤ s.getD i 0 && s.getD i 0 ≤ (b.at i).hi && (!(b.at i).whole || (s.getD i 0).den == 1)
theorem holdsPoint_sound {b : Env} {s : Array Rat} (h : b.holdsPoint s = true) : b.has (pointOf (K := K) s) := by
  simp only [Env.holdsPoint, Bool.and_eq_true, List.all_eq_true, List.mem_range, beq_iff_eq, decide_eq_true_eq] at h
  intro i
  by_cases c : i < b.size
  · obtain ⟨⟨h1, h2⟩, h3⟩ := h.2 i c
    refine ⟨⟨rat_le h1, rat_le h2⟩, fun w => ?_⟩
    simp only [w, Bool.not_true, Bool.false_or, beq_iff_eq] at h3
    refine ⟨(s.getD i 0).num, ?_⟩
    simp only [pointOf, ofRat, h3]; rw [Semiring.natCast_one]; grind
  · have e : b.at i = ⟨0, 0, false⟩ := by unfold Env.at; simp [Array.getD_eq_getD_getElem?, Array.getElem?_eq_none (show b.size ≤ i by omega)]
    have e2 : s.getD i 0 = 0 := by simp [Array.getD_eq_getD_getElem?, Array.getElem?_eq_none (show s.size ≤ i by omega)]
    rw [e]; simp only [pointOf, e2]; exact ⟨point_sound 0, by simp⟩
theorem point_has (s : Array Rat) : (Env.point s).has (pointOf (K := K) s) := by
  intro i
  have : (Env.point s).at i = ⟨s.getD i 0, s.getD i 0, false⟩ := by
    unfold Env.point Env.at
    by_cases c : i < s.size <;> simp [c, Array.getD_eq_getD_getElem?]
  rw [this]; exact ⟨point_sound _, by simp⟩
def Rel.not (r : Rel) : Rel := match r.kind with | .le => ⟨.lt, r.b, r.a⟩ | .lt => ⟨.le, r.b, r.a⟩
theorem not_sound (r : Rel) (p : Nat → K) (h : r.not.true p) : ¬ r.true p := by
  obtain ⟨k, a, b⟩ := r; cases k <;> simp only [Rel.not, Rel.true] at * <;> grind
def Rel.refute (rs : List Rule) (r : Rel) (b : Env) (s : Array Rat) : Bool :=
  b.holdsPoint s && r.not.at [] (Env.point s) && rs.all fun u => (Rel.mk .le u.1 u.2).at [] (Env.point s)
/-- If this passes there really is a setting, inside the ranges and the rules, where the relation fails. -/
theorem refute_sound (rs : List Rule) (r : Rel) (b : Env) (s : Array Rat) (h : r.refute rs b s = true) :
    ∃ p : Nat → K, b.has p ∧ (∀ u ∈ rs, Rule.ok u p) ∧ ¬ r.true p := by
  simp only [Rel.refute, Bool.and_eq_true, List.all_eq_true] at h
  refine ⟨pointOf s, holdsPoint_sound h.1.1, fun u m => ?_, not_sound r _ ?_⟩
  · exact rel_sound [] ⟨.le, u.1, u.2⟩ .leaf (Env.point s) (h.2 u m) _ (point_has s) (by simp)
  · exact rel_sound [] r.not .leaf (Env.point s) h.1.2 _ (point_has s) (by simp)

/-! ## Which way a formula goes, and how fast: exact differences, no calculus -/
def put (p : Nat → K) (i : Nat) (x : K) : Nat → K := fun j => if j = i then x else p j
theorem put_same (p : Nat → K) (i x) : put p i x i = x := by simp [put]
theorem put_other (p : Nat → K) {i j} (x) (h : j ≠ i) : put p i x j = p j := by simp [put, h]
def F.subst (f : F) (i : Nat) (w : F) : F := match f with
  | .par j => if j = i then w else .par j | .lit q d => .lit q d
  | .add a b => .add (a.subst i w) (b.subst i w) | .sub a b => .sub (a.subst i w) (b.subst i w)
  | .mul a b => .mul (a.subst i w) (b.subst i w)
theorem subst_eval (i : Nat) (w f : F) (p : Nat → K) : (f.subst i w).eval p = f.eval (put p i (w.eval p)) := by
  induction f with
  | par j => simp only [F.subst, put]; split <;> simp_all [F.eval, put]
  | lit _ _ => rfl
  | add _ _ ha hb | sub _ _ ha hb | mul _ _ ha hb => simp only [F.subst, F.eval, ha, hb]
def F.free (i : Nat) : F → Bool
  | .par j => j != i | .lit _ _ => true
  | .add a b | .sub a b | .mul a b => a.free i && b.free i
theorem F.free_eval (i : Nat) (f : F) (h : f.free i = true) (p q : Nat → K) (e : ∀ j, j ≠ i → p j = q j) : f.eval p = f.eval q := by
  induction f with
  | par j => exact e j (by simpa [F.free] using h)
  | lit _ _ => rfl
  | add _ _ ha hb | sub _ _ ha hb | mul _ _ ha hb =>
    simp only [F.free, Bool.and_eq_true] at h; simp only [F.eval, ha h.1, hb h.2]
/-- `f.slope i j`: how fast `f` changes on average while setting `i` goes to the value kept in `j`. -/
def F.slope (i j : Nat) : F → F
  | .par k => .lit (if k = i then 1 else 0) {} | .lit _ _ => .lit 0 {}
  | .add a b => .add (a.slope i j) (b.slope i j) | .sub a b => .sub (a.slope i j) (b.slope i j)
  | .mul a b => .add (.mul (a.slope i j) (b.subst i (.par j))) (.mul a (b.slope i j))
/-- The change is the slope times the step, exactly. -/
theorem slope_exact (i j : Nat) (f : F) (p : Nat → K) :
    f.eval (put p i (p j)) - f.eval p = (p j - p i) * (f.slope i j).eval p := by
  induction f with
  | par k => by_cases c : k = i
             · subst c; simp only [F.eval, put_same, F.slope, ite_true, rat_one]; grind
             · simp only [F.eval, put_other _ _ c, F.slope, c, ite_false, rat_zero]; grind
  | lit _ _ => simp only [F.eval, F.slope, rat_zero]; grind
  | add a b ha hb | sub a b ha hb => simp only [F.eval, F.slope] at *; grind
  | mul a b ha hb =>
    have s : (b.subst i (.par j)).eval p = b.eval (put p i (p j)) := subst_eval i (.par j) b p
    simp only [F.eval, F.slope, s] at *; grind

/-- `f` climbs by at least `m` for each unit of setting `i`, everywhere in the box. -/
def climbs (f : F) (i : Nat) (m : Rat) (t : Tree) (b : Env) : Bool :=
  decide (i < b.size) && f.free b.size && Rel.check [] ⟨.le, .lit m {}, f.slope i b.size⟩ t (b.push (b.at i))
theorem climbs_sound (f : F) (i : Nat) (m : Rat) (t : Tree) (b : Env) (h : climbs f i m t b = true)
    (p : Nat → K) (x y : K) (hx : b.has (put p i x)) (hy : b.has (put p i y)) (l : x ≤ y) :
    ofRat m * (y - x) ≤ f.eval (put p i y) - f.eval (put p i x) := by
  simp only [climbs, Bool.and_eq_true, decide_eq_true_eq] at h
  obtain ⟨⟨h1, h2⟩, h3⟩ := h
  have ne : i ≠ b.size := by omega
  let r := put (put p i x) b.size y
  have rs : Env.has (b.push (b.at i)) r := by
    intro j
    by_cases c : j = b.size
    · subst c
      have e : Env.at (b.push (b.at i)) b.size = b.at i := by simp [Env.at, Array.getD_eq_getD_getElem?]
      rw [e]; have := hy i; rw [put_same] at this; simpa [r, put_same] using this
    · have e : Env.at (b.push (b.at i)) j = b.at j := by
        simp only [Env.at, Array.getD_eq_getD_getElem?, Array.getElem?_push]; simp [c]
      rw [e]; have := hx j; simpa [r, put_other _ _ c] using this
  have k := rel_sound [] _ t _ h3 r rs (by simp)
  simp only [Rel.true, F.eval] at k
  have s := slope_exact i b.size f r
  have r1 : r b.size = y := put_same _ _ _
  have r2 : r i = x := by simp only [r]; rw [put_other _ _ ne, put_same]
  have e1 : f.eval r = f.eval (put p i x) := F.free_eval b.size f h2 _ _ fun j hj => put_other _ _ hj
  have e2 : f.eval (put r i y) = f.eval (put p i y) := F.free_eval b.size f h2 _ _ fun j hj => by
    by_cases c : j = i
    · subst c; rw [put_same, put_same]
    · rw [put_other _ _ c, put_other _ _ c]; simp only [r]; rw [put_other _ _ hj, put_other _ _ c]
  rw [r1, r2, e1, e2] at s
  have := OrderedRing.mul_le_mul_of_nonneg_left k (show 0 ≤ y - x by grind)
  grind

/-! ## Targets worked back -/
/-- Numbers without gaps: a formula that goes from below a value to above it takes that value. -/
def NoGaps (K) [Number K] : Prop := ∀ (f : F) (i : Nat) (p : Nat → K) (x y v : K), x ≤ y →
  f.eval (put p i x) ≤ v → v ≤ f.eval (put p i y) → ∃ z, x ≤ z ∧ z ≤ y ∧ f.eval (put p i z) = v

/-- "Make `f` equal `goal` by turning `free`." The kernel answers with a bracket. -/
structure Target where
  f : F
  goal : Rat
  free : Nat
deriving Repr
structure Answer where
  falls : Bool     -- the formula falls as the setting grows
  lo : Rat
  hi : Rat
  least : Rat      -- it changes at least this much for each unit
  climb : Tree
  low : Tree
  high : Tree
  near : Tree
  near' : Tree
  off : Rat        -- everything in the bracket is this near to the goal
deriving Inhabited
def Target.dir (t : Target) (falls : Bool) : F := if falls then .sub (.lit t.goal {}) t.f else .sub t.f (.lit t.goal {})
def Target.check (t : Target) (a : Answer) (b : Env) : Bool :=
  let g := t.dir a.falls; let x := b.at t.free; let z : F := .lit 0 {}
  let bracket := b.set t.free ⟨a.lo, a.hi, false⟩
  !x.whole && x.lo ≤ a.lo && a.lo ≤ a.hi && a.hi ≤ x.hi && 0 < a.least
  && climbs g t.free a.least a.climb b
  && Rel.check [] ⟨.le, g, z⟩ a.low (b.set t.free ⟨a.lo, a.lo, false⟩)
  && Rel.check [] ⟨.le, z, g⟩ a.high (b.set t.free ⟨a.hi, a.hi, false⟩)
  && Rel.check [] ⟨.le, .lit (-a.off) {}, g⟩ a.near bracket && Rel.check [] ⟨.le, g, .lit a.off {}⟩ a.near' bracket
/-- What an answer promises, whatever the other settings are within the box. -/
structure Target.Answered (t : Target) (a : Answer) (b : Env) (K) [Number K] : Prop where
  /-- Two settings that both reach the goal are the same. -/
  one : ∀ (p : Nat → K) (x y : K), b.has (put p t.free x) → b.has (put p t.free y) →
    t.f.eval (put p t.free x) = ofRat t.goal → t.f.eval (put p t.free y) = ofRat t.goal → x = y
  /-- It lies in the bracket. -/
  where_ : ∀ (p : Nat → K) (x : K), b.has (put p t.free x) →
    t.f.eval (put p t.free x) = ofRat t.goal → ofRat a.lo ≤ x ∧ x ≤ ofRat a.hi
  /-- Any setting in the bracket misses the goal by at most `off`. -/
  near : ∀ (p : Nat → K) (x : K), b.has (put p t.free x) → ofRat a.lo ≤ x → x ≤ ofRat a.hi →
    ofRat t.goal - ofRat a.off ≤ t.f.eval (put p t.free x) ∧ t.f.eval (put p t.free x) ≤ ofRat t.goal + ofRat a.off
  /-- It is there, if numbers have no gaps. -/
  some : NoGaps K → ∀ p : Nat → K, b.has p → ∃ x, b.has (put p t.free x) ∧ t.f.eval (put p t.free x) = ofRat t.goal

theorem put_self (p : Nat → K) (i) : put p i (p i) = p := by funext j; simp only [put]; split <;> simp_all
theorem put_put (p : Nat → K) (i x y) : put (put p i x) i y = put p i y := by funext j; simp only [put]; split <;> rfl
theorem has_put {b : Env} {p : Nat → K} {i : Nat} {x : K} (h : b.has p) (hx : (b.at i).has x) : b.has (put p i x) := by
  intro j; by_cases c : j = i
  · subst c; rw [put_same]; exact hx
  · rw [put_other _ _ c]; exact h j
theorem has_put_set {b : Env} {p : Nat → K} {i : Nat} {x : K} {v : Ax} (h : b.has p) (s : i < b.size) (hv : v.has x) :
    (b.set i v).has (put p i x) := by
  intro j; rw [env_set]; by_cases c : j = i
  · subst c; rw [put_same]; simpa [s] using hv
  · rw [put_other _ _ c]; have : ¬ (i = j ∧ j < b.size) := by grind
    simp only [this, ite_false]; exact h j

/-- **An accepted answer keeps its promise**: there, only there, and within the stated distance. -/
theorem target_sound (t : Target) (a : Answer) (b : Env) (h : t.check a b = true) : t.Answered a b K := by
  simp only [Target.check, Bool.and_eq_true, decide_eq_true_eq] at h
  obtain ⟨⟨⟨⟨⟨⟨⟨⟨⟨w, l1⟩, l2⟩, l3⟩, m0⟩, c⟩, r1⟩, r2⟩, r3⟩, r4⟩ := h
  have sz : t.free < b.size := by simp only [climbs, Bool.and_eq_true, decide_eq_true_eq] at c; exact c.1.1
  have w' : (b.at t.free).whole = false := by simpa using w
  have dirE : ∀ q : Nat → K, (t.dir a.falls).eval q = if a.falls then ofRat t.goal - t.f.eval q else t.f.eval q - ofRat t.goal := by
    intro q; unfold Target.dir; split <;> simp only [F.eval]
  have L1 := rat_le (K := K) l1; have L2 := rat_le (K := K) l2; have L3 := rat_le (K := K) l3
  have M0 := rat_lt (K := K) m0; rw [rat_zero] at M0
  have zeroE : ∀ q : Nat → K, (F.lit 0 {}).eval q = 0 := fun q => rat_zero
  have step := climbs_sound (K := K) _ _ _ _ _ c
  have atLo : ∀ p : Nat → K, b.has p → (t.dir a.falls).eval (put p t.free (ofRat a.lo)) ≤ 0 := by
    intro p hp
    have := rel_sound [] _ _ _ r1 _ (has_put_set (x := ofRat a.lo) hp sz ⟨point_sound _, by simp⟩) (by simp)
    simp only [Rel.true] at this; rw [zeroE] at this; exact this
  have atHi : ∀ p : Nat → K, b.has p → 0 ≤ (t.dir a.falls).eval (put p t.free (ofRat a.hi)) := by
    intro p hp
    have := rel_sound [] _ _ _ r2 _ (has_put_set (x := ofRat a.hi) hp sz ⟨point_sound _, by simp⟩) (by simp)
    simp only [Rel.true] at this; rw [zeroE] at this; exact this
  have hLo : ∀ p : Nat → K, b.has p → b.has (put p t.free (ofRat a.lo)) := fun p hp =>
    has_put hp ⟨⟨L1, by simp only at *; grind⟩, by simp [w']⟩
  have hHi : ∀ p : Nat → K, b.has p → b.has (put p t.free (ofRat a.hi)) := fun p hp =>
    has_put hp ⟨⟨by simp only at *; grind, L3⟩, by simp [w']⟩
  have goal0 : ∀ q : Nat → K, t.f.eval q = ofRat t.goal ↔ (t.dir a.falls).eval q = 0 := by
    intro q; rw [dirE]; split <;> grind
  -- a strictly climbing formula has no two equal values
  have order : ∀ (p : Nat → K) (x y : K), b.has (put p t.free x) → b.has (put p t.free y) →
      (t.dir a.falls).eval (put p t.free y) ≤ (t.dir a.falls).eval (put p t.free x) → y ≤ x := by
    intro p x y hx hy e
    by_cases q : y ≤ x
    · exact q
    · have := step p x y hx hy (by grind)
      have := OrderedRing.mul_pos M0 (show 0 < y - x by grind)
      grind
  constructor
  · intro p x y hx hy e1 e2
    rw [goal0] at e1 e2
    have := order p x y hx hy (by grind); have := order p y x hy hx (by grind); grind
  · intro p x hx e
    rw [goal0] at e
    have a1 := atLo _ hx; have a2 := atHi _ hx; have b1 := hLo _ hx; have b2 := hHi _ hx
    rw [put_put] at a1 a2 b1 b2
    exact ⟨order p x _ hx b1 (by grind), order p _ x b2 hx (by grind)⟩
  · intro p x hx x1 x2
    have hb : (b.set t.free ⟨a.lo, a.hi, false⟩).has (put p t.free x) := by
      have := has_put_set (i := t.free) (x := x) (v := ⟨a.lo, a.hi, false⟩) hx sz ⟨⟨x1, x2⟩, by simp⟩
      rwa [put_put] at this
    have q1 := rel_sound [] _ _ _ r3 _ hb (by simp); have q2 := rel_sound [] _ _ _ r4 _ hb (by simp)
    have e : (ofRat (-a.off) : K) = - ofRat a.off := ofRat_neg _
    simp only [Rel.true] at q1 q2; rw [dirE] at q1 q2; simp only [F.eval, e] at q1 q2
    split at q1 <;> simp_all <;> grind
  · intro ng p hp
    obtain ⟨z, z1, z2, z3⟩ := ng (t.dir a.falls) t.free p (ofRat a.lo) (ofRat a.hi) 0 L2 (atLo p hp) (atHi p hp)
    exact ⟨z, has_put hp ⟨⟨by simp only; grind, by simp only; grind⟩, by simp [w']⟩, (goal0 _).2 z3⟩

/-- The goal is out of reach: everywhere in the box the formula stays below it, or above it. -/
def Target.never (t : Target) (above : Bool) (tr : Tree) (b : Env) : Bool :=
  Rel.check [] (if above then ⟨.lt, .lit t.goal {}, t.f⟩ else ⟨.lt, t.f, .lit t.goal {}⟩) tr b
theorem never_sound (t : Target) (above : Bool) (tr : Tree) (b : Env) (h : t.never above tr b = true) :
    ∀ p : Nat → K, b.has p → t.f.eval p ≠ ofRat t.goal := by
  intro p hp e
  have := rel_sound [] _ tr b h p hp (by simp)
  cases above
  · have u : t.f.eval p < ofRat t.goal := this
    rw [e] at u; clear e this; grind
  · have u : ofRat t.goal < t.f.eval p := this
    rw [e] at u; clear e this; grind

/-! ## Limits that depend on one another -/
/-- For every setting of the others, some value of `i` obeys all the rules. -/
def Roomy (K) [Number K] (rs : List Rule) (i : Nat) (b : Env) : Prop :=
  ∀ p : Nat → K, b.has p → ∃ x, b.has (put p i x) ∧ ∀ r ∈ rs, Rule.ok r (put p i x)
/-- The formula gives whole numbers: a written one, or another whole setting. -/
def F.isWhole (b : Env) : F → Bool
  | .lit q _ => q.den == 1 | .par j => (b.at j).whole | _ => false
theorem isWhole_sound (b : Env) (p : Nat → K) (hp : b.has p) (w : F) (h : w.isWhole b = true) : ∃ n : Int, w.eval p = (n : K) := by
  cases w with
  | lit q d =>
    simp only [F.isWhole, beq_iff_eq] at h
    exact ⟨q.num, by simp only [F.eval, ofRat, h]; rw [Semiring.natCast_one]; grind⟩
  | par j => exact (hp j).2 h
  | _ => cases h
inductive Wit | leaf (w : F) | cut (axis : Nat) (l r : Wit)
deriving Inhabited
def Wit.check (rs : List Rule) (i : Nat) (whole : Env) : Wit → Env → Bool
  | .leaf w, b =>
    let x := whole.at i
    Rel.at [] ⟨.le, .lit x.lo {}, w⟩ b && Rel.at [] ⟨.le, w, .lit x.hi {}⟩ b
    && (!x.whole || w.isWhole b)
    && rs.all fun r => Rel.at [] ⟨.le, r.1.subst i w, r.2.subst i w⟩ b
  | .cut j l r, b => l.check rs i whole (b.left j) && r.check rs i whole (b.right j)
theorem wit_core (rs : List Rule) (i : Nat) (whole : Env) (t : Wit) : ∀ b, t.check rs i whole b = true →
    ∀ p : Nat → K, whole.has p → b.has p → ∃ x, whole.has (put p i x) ∧ ∀ r ∈ rs, Rule.ok r (put p i x) := by
  induction t with
  | leaf w =>
    intro b h p hw hp
    simp only [Wit.check, Bool.and_eq_true, List.all_eq_true] at h
    obtain ⟨⟨⟨h1, h2⟩, h3⟩, h4⟩ := h
    have q1 := at_sound h1 p hp; have q2 := at_sound h2 p hp
    simp only [Rel.true] at q1 q2
    have whole_ok : (whole.at i).whole = true → ∃ n : Int, w.eval p = (n : K) := fun c => by
      rw [c, Bool.not_true, Bool.false_or] at h3; exact isWhole_sound b p hp w h3
    have ax : (whole.at i).has (w.eval p) := And.intro ⟨q1, q2⟩ whole_ok
    refine Exists.intro (w.eval p) (And.intro (has_put hw ax) fun r m => ?_)
    have := at_sound (h4 r m) p hp
    simp only [Rel.true, subst_eval] at this; exact this
  | cut j l r hl hr =>
    intro b h p hw hp
    simp only [Wit.check, Bool.and_eq_true] at h
    rcases env_cover b j p hp with q | q
    · exact hl _ h.1 p hw q
    · exact hr _ h.2 p hw q
/-- **The narrowed range is never empty.** -/
theorem roomy_sound (rs : List Rule) (i : Nat) (b : Env) (t : Wit) (h : t.check rs i b b = true) : Roomy K rs i b :=
  fun p hp => wit_core rs i b t b h p hp hp

/-- No setting in the box obeys the rules. -/
def dead (rs : List Rule) (t : Tree) (b : Env) : Bool := Rel.check rs ⟨.lt, .lit 0 {}, .lit 0 {}⟩ t b
theorem dead_sound (rs : List Rule) (t : Tree) (b : Env) (h : dead rs t b = true) (p : Nat → K) (hp : b.has p) :
    ¬ ∀ r ∈ rs, Rule.ok r p := by
  intro hs; have := rel_sound rs _ t b h p hp hs; simp only [Rel.true] at this; grind
def pin (s : Array Rat) (i : Nat) (x : Ax) : Env := (Env.point s).set i x
/-- The others can be set so that nothing is left for `i`. -/
def stuck (rs : List Rule) (i : Nat) (b : Env) (s : Array Rat) (t : Tree) : Bool :=
  decide (i < s.size) && b.holdsPoint s && dead rs t (pin s i (b.at i))
theorem stuck_sound (rs : List Rule) (i : Nat) (b : Env) (s : Array Rat) (t : Tree) (h : stuck rs i b s t = true) :
    ¬ Roomy K rs i b := by
  simp only [stuck, Bool.and_eq_true, decide_eq_true_eq] at h
  intro r
  obtain ⟨x, hx, ok⟩ := r (pointOf s) (holdsPoint_sound h.1.2)
  refine dead_sound rs t _ h.2 _ ?_ ok
  refine has_put_set (point_has s) (by simpa [Env.point] using h.1.1) ?_
  have := hx i; rwa [put_same] at this

/-- The narrowed range of `i` with the others at `s`: all of it obeys the rules, and nothing a step beyond it does. -/
structure Narrowed (K) [Number K] (rs : List Rule) (i : Nat) (b : Env) (s : Array Rat) (lo hi step : Rat) : Prop where
  inside : ∀ x : K, ofRat lo ≤ x → x ≤ ofRat hi → ∀ r ∈ rs, Rule.ok r (put (pointOf s) i x)
  below : ∀ x : K, ofRat (b.at i).lo ≤ x → x ≤ ofRat (lo - step) → ¬ ∀ r ∈ rs, Rule.ok r (put (pointOf s) i x)
  above : ∀ x : K, ofRat (hi + step) ≤ x → x ≤ ofRat (b.at i).hi → ¬ ∀ r ∈ rs, Rule.ok r (put (pointOf s) i x)
def narrowed (rs : List Rule) (i : Nat) (b : Env) (s : Array Rat) (lo hi step : Rat) : Bool :=
  decide (i < s.size) && (rs.all fun r => Rel.at [] ⟨.le, r.1, r.2⟩ (pin s i ⟨lo, hi, false⟩))
  && dead rs .leaf (pin s i ⟨(b.at i).lo, lo - step, false⟩) && dead rs .leaf (pin s i ⟨hi + step, (b.at i).hi, false⟩)
theorem narrowed_sound (rs : List Rule) (i : Nat) (b : Env) (s : Array Rat) (lo hi step : Rat)
    (h : narrowed rs i b s lo hi step = true) : Narrowed K rs i b s lo hi step := by
  simp only [narrowed, Bool.and_eq_true, decide_eq_true_eq, List.all_eq_true] at h
  obtain ⟨⟨⟨z, h1⟩, h2⟩, h3⟩ := h
  have go : ∀ (u v : Rat) (x : K), ofRat u ≤ x → x ≤ ofRat v → (pin s i ⟨u, v, false⟩).has (put (pointOf s) i x) :=
    fun u v x a c => has_put_set (point_has s) (by simpa [Env.point] using z) ⟨⟨a, c⟩, by simp⟩
  exact ⟨fun x a c r m => rel_sound [] ⟨.le, r.1, r.2⟩ .leaf _ (h1 r m) _ (go _ _ x a c) (by simp),
    fun x a c => dead_sound rs .leaf _ h2 _ (go _ _ x a c), fun x a c => dead_sound rs .leaf _ h3 _ (go _ _ x a c)⟩

/-! ## Whole numbers: a row, for every number of holes at once -/
/-- Things of radius `r` in a row, `pitch` apart, stay `d` apart: any two, however many there are. -/
theorem row_apart (pitch r d x y c : K) (h : r + r + d ≤ pitch) (hd : 0 ≤ d) (hr : 0 ≤ r) (i j : Nat) (l : i < j)
    (hx1 : x - (c + (i : K) * pitch) ≤ r) (hy1 : (c + (j : K) * pitch) - y ≤ r) : d ≤ y - x := by
  have e : ((j : Int) : K) = ((i : Int) : K) + ((j - i : Int) : K) := by rw [← cast_add]; congr 1; omega
  have g := cast_le (K := K) (show (1:Int) ≤ (j - i : Int) by omega); rw [cast_one] at g
  rw [Ring.intCast_natCast, Ring.intCast_natCast] at e
  have := OrderedRing.mul_le_mul_of_nonneg_right g (show 0 ≤ pitch by grind)
  rw [e] at hy1; grind
end Geo

#print axioms Geo.of_mul
#print axioms Geo.npow_pos
#print axioms Geo.zpow_pos
#print axioms Geo.of_pos
#print axioms Geo.homogeneous
#print axioms Geo.one_npow
#print axioms Geo.one_zpow
#print axioms Geo.length_scales
#print axioms Geo.truth_ignores_units
#print axioms Geo.mixed_depends_on_units
#print axioms Geo.rat_le
#print axioms Geo.rat_int
#print axioms Geo.rat_zero
#print axioms Geo.rat_one
#print axioms Geo.rat_lt
#print axioms Geo.insVar_eval
#print axioms Geo.mulVars_eval
#print axioms Geo.insMono_eval
#print axioms Geo.addPoly_eval
#print axioms Geo.mulMono_eval
#print axioms Geo.mulPoly_eval
#print axioms Geo.poly_eval
#print axioms Geo.low_le
#print axioms Geo.le_high
#print axioms Geo.slope_low
#print axioms Geo.slope_high
#print axioms Geo.mul_sound
#print axioms Geo.add_sound
#print axioms Geo.sub_sound
#print axioms Geo.point_sound
#print axioms Geo.F.range_sound
#print axioms Geo.varsR_sound
#print axioms Geo.polyR_sound
#print axioms Geo.least_sound
#print axioms Geo.env_set
#print axioms Geo.env_has_set
#print axioms Geo.env_cover
#print axioms Geo.rel_sound
#print axioms Geo.at_sound
#print axioms Geo.holdsPoint_sound
#print axioms Geo.point_has
#print axioms Geo.not_sound
#print axioms Geo.refute_sound
#print axioms Geo.put_same
#print axioms Geo.put_other
#print axioms Geo.subst_eval
#print axioms Geo.F.free_eval
#print axioms Geo.slope_exact
#print axioms Geo.climbs_sound
#print axioms Geo.put_self
#print axioms Geo.put_put
#print axioms Geo.has_put
#print axioms Geo.has_put_set
#print axioms Geo.target_sound
#print axioms Geo.never_sound
#print axioms Geo.isWhole_sound
#print axioms Geo.wit_core
#print axioms Geo.roomy_sound
#print axioms Geo.dead_sound
#print axioms Geo.stuck_sound
#print axioms Geo.narrowed_sound
#print axioms Geo.row_apart
