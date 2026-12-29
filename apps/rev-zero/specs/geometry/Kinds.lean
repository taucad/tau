import Quantity
import Rules
import Space
/-! What a setting does to a part: only its look, only its place, only its size. Each kind has a meaning
about sets of points, and a check that is proved. Core Lean only. -/
namespace Geo
open Lean Grind Field.NormNum
attribute [local instance] Ring.intCast Semiring.natCast
variable {K : Type} [Number K]

/-! ## From a formula with units to one a shape is made of -/
def times (n : Nat) (e : E) : E := match n with | 0 => .c 0 | 1 => e | n + 2 => .add e (times (n + 1) e)
theorem times_eval (p : Nat → K) (e : E) : ∀ n : Nat, (times n e).eval p = (n : K) * e.eval p
  | 0 => by simp only [times, E.eval, cast_zero, Semiring.natCast_zero]; grind
  | 1 => by simp only [times, Semiring.natCast_one]; grind
  | n + 2 => by simp only [times, E.eval, times_eval p e (n + 1), Semiring.natCast_add, Semiring.natCast_one]; grind
/-- Shapes know sums and whole multiples only. Anything else is refused, not approximated. -/
def F.toE : F → Option E
  | .par i => some (.ax i)
  | .lit q _ => if q.den = 1 then some (.c q.num) else none
  | .add a b => do return .add (← a.toE) (← b.toE)
  | .sub a b => do return .sub (← a.toE) (← b.toE)
  | .mul (.lit q _) b => if q.den = 1 ∧ 0 ≤ q.num ∧ q.num ≤ 64 then do return times q.num.toNat (← b.toE) else none
  | .mul _ _ => none
theorem toE_eval (p : Nat → K) (f : F) : ∀ e, f.toE = some e → e.eval p = f.eval p := by
  induction f with
  | par i => intro e h; cases h; rfl
  | lit q d =>
    intro e h; simp only [F.toE] at h; split at h
    · rename_i c; cases h; simp only [E.eval, F.eval, ofRat, c]; rw [Semiring.natCast_one]; grind
    · cases h
  | add a b ha hb | sub a b ha hb =>
    intro e h
    cases x : a.toE with
    | none => simp [F.toE, x] at h
    | some x' => cases y : b.toE with
      | none => simp [F.toE, x, y] at h
      | some y' => simp [F.toE, x, y] at h; subst h; simp only [E.eval, F.eval, ha _ x, hb _ y]
  | mul a b _ hb =>
    intro e h
    cases a with
    | lit q d =>
      simp only [F.toE] at h; split at h
      · rename_i c; obtain ⟨c1, c2, _⟩ := c
        cases y : b.toE with
        | none => simp [y] at h
        | some y' =>
          simp [y] at h; subst h
          have e : ((q.num.toNat : Nat) : K) = ((q.num.toNat : Int) : K) := by rw [Ring.intCast_natCast]
          rw [times_eval, hb _ y, e, Int.toNat_of_nonneg c2]
          simp only [F.eval, ofRat, c1]; rw [Semiring.natCast_one]; grind
      · cases h
    | _ => simp [F.toE] at h

/-! ## Shapes do not depend on the unit of length either -/
/-- The shape with its written lengths multiplied by `k`. -/
noncomputable def E.evalIn (k : K) (p : Nat → K) : E → K
  | .ax i => p i | .c q => k * (q : K)
  | .add a b => a.evalIn k p + b.evalIn k p | .sub a b => a.evalIn k p - b.evalIn k p
  | .min a b => lesser (a.evalIn k p) (b.evalIn k p) | .max a b => greater (a.evalIn k p) (b.evalIn k p)
  | .hyp a b => Number.sqrt (a.evalIn k p * a.evalIn k p + b.evalIn k p * b.evalIn k p)
theorem root_scale (k a b : K) (hk : 0 ≤ k) :
    Number.sqrt (k*a*(k*a) + k*b*(k*b)) = k * Number.sqrt (a*a + b*b) := by
  have s1 := hyp_sq (k*a) (k*b); have s2 := hyp_sq a b
  have n1 := hyp_nonneg (k*a) (k*b); have n2 := OrderedRing.mul_nonneg hk (hyp_nonneg a b)
  have e : k * Number.sqrt (a*a + b*b) * (k * Number.sqrt (a*a + b*b)) = k*a*(k*a) + k*b*(k*b) := by
    generalize Number.sqrt (a*a + b*b) = r at *; clear s1 n1 n2 hk; grind
  have l1 := le_of_sq_le n2 (by rw [s1, e]; grind)
  have l2 := le_of_sq_le n1 (a := k * Number.sqrt (a*a + b*b)) (by clear l1; rw [e, s1]; grind)
  clear s1 s2 n1 n2 e hk; grind
theorem lesser_scale (k a b : K) (hk : 0 < k) : lesser (k*a) (k*b) = k * lesser a b := by
  have := Field.IsOrdered.mul_le_mul_iff_of_pos_left (a := a) (b := b) hk
  by_cases c : a ≤ b <;> simp only [lesser, this, c, ite_true, ite_false]
theorem greater_scale (k a b : K) (hk : 0 < k) : greater (k*a) (k*b) = k * greater a b := by
  have := Field.IsOrdered.mul_le_mul_iff_of_pos_left (a := a) (b := b) hk
  by_cases c : a ≤ b <;> simp only [greater, this, c, ite_true, ite_false]
theorem lesser_add (a b s : K) : lesser (a + s) (b + s) = lesser a b + s := by simp only [lesser]; grind
theorem greater_add (a b s : K) : greater (a + s) (b + s) = greater a b + s := by simp only [greater]; grind
theorem shape_scales (k : K) (hk : 0 < k) (p q : Nat → K) (e : E) (h : ∀ i, e.free [i] = false → q i = k * p i) :
    e.evalIn k q = k * e.eval p := by
  induction e with
  | ax i => exact h i (by simp [E.free])
  | c _ => rfl
  | add a b ha hb | sub a b ha hb | min a b ha hb | max a b ha hb | hyp a b ha hb =>
    simp only [E.free, Bool.and_eq_false_iff] at h
    simp only [E.evalIn, E.eval, ha fun i x => h i (.inl x), hb fun i x => h i (.inr x)]
    first | exact root_scale k _ _ (by grind) | exact lesser_scale k _ _ hk | exact greater_scale k _ _ hk | grind
/-- A point is in a shape in one unit of length exactly when it is in any other. -/
theorem solid_ignores_units (k : K) (hk : 0 < k) (p q : Nat → K) (h : ∀ i, q i = k * p i) (e : E) :
    e.evalIn k q ≤ 0 ↔ e.solid p := by
  rw [shape_scales k hk p q e fun i _ => h i]
  have := Field.IsOrdered.mul_le_mul_iff_of_pos_left (a := e.eval p) (b := 0) hk
  simp only [E.solid]; grind

/-! ## Moving along: how a formula changes when several axes move together -/
/-- Move axis `j` by `w j` for each step: `e` changes by the answer for each step, if there is one answer. -/
def E.drift (w : Nat → Int) : E → Option Int
  | .ax j => some (w j) | .c _ => some 0
  | .add a b => match a.drift w, b.drift w with | some x, some y => some (x + y) | _, _ => none
  | .sub a b => match a.drift w, b.drift w with | some x, some y => some (x - y) | _, _ => none
  | .min a b | .max a b => match a.drift w, b.drift w with | some x, some y => if x = y then some x else none | _, _ => none
  | .hyp a b => match a.drift w, b.drift w with | some x, some y => if x = 0 ∧ y = 0 then some 0 else none | _, _ => none
theorem drift_sound (w : Nat → Int) (p q : Nat → K) (t : K) (h : ∀ j, q j = p j + t * (w j : K)) (e : E) :
    ∀ d, e.drift w = some d → e.eval q = e.eval p + t * (d : K) := by
  induction e with
  | ax j => intro d e; simp only [E.drift, Option.some.injEq] at e; subst e; exact h j
  | c _ => intro d e; simp only [E.drift, Option.some.injEq] at e; subst e; simp only [E.eval, cast_zero]; grind
  | add a b ha hb | sub a b ha hb =>
    intro d e; simp only [E.drift] at e; split at e
    · rename_i x y hx hy; simp only [Option.some.injEq] at e; subst e
      simp only [E.eval, ha _ hx, hb _ hy, cast_add, cast_sub]; grind
    · cases e
  | min a b ha hb | max a b ha hb =>
    intro d e; simp only [E.drift] at e; split at e
    · rename_i x y hx hy; split at e
      · rename_i c; subst c; simp only [Option.some.injEq] at e; subst e
        simp only [E.eval, ha _ hx, hb _ hy, lesser_add, greater_add]
      · cases e
    · cases e
  | hyp a b ha hb =>
    intro d e; simp only [E.drift] at e; split at e
    · rename_i x y hx hy; split at e
      · rename_i c; obtain ⟨rfl, rfl⟩ := c; simp only [Option.some.injEq] at e; subst e
        have h1 := ha _ hx; have h2 := hb _ hy; rw [cast_zero] at h1 h2 ⊢
        simp only [E.eval, h1, h2, show a.eval p + t * 0 = a.eval p by grind, show b.eval p + t * 0 = b.eval p by grind]; grind
      · cases e
    · cases e
/-- One step of setting `i`, and of space along `c`. -/
def along (i : Nat) (c : Int × Int × Int) : Nat → Int := fun j =>
  if j = i then 1 else match j with | 0 => c.1 | 1 => c.2.1 | 2 => c.2.2 | _ => 0
/-- Turning setting `i` carries the shape along `c`, and changes nothing else. -/
def rides (e : E) (i : Nat) (c : Int × Int × Int) : Bool := decide (3 ≤ i) && e.drift (along i c) == some 0
def V.shift (v : V K) (t : K) (c : Int × Int × Int) : V K := ⟨v.x + t * (c.1 : K), v.y + t * (c.2.1 : K), v.z + t * (c.2.2 : K)⟩
theorem rides_sound (e : E) (i c) (h : rides e i c = true) (s u : Nat → K) (hs : ∀ j, j ≠ i → s j = u j) (v : V K) :
    e.eval (glue v s) = e.eval (glue (v.shift (u i - s i) c) u) := by
  simp only [rides, Bool.and_eq_true, decide_eq_true_eq, beq_iff_eq] at h
  have := drift_sound (along i c) (glue v s) (glue (v.shift (u i - s i) c) u) (u i - s i) (fun j => ?_) e 0 h.2
  · rw [cast_zero] at this; grind
  · match j with
    | 0 => simp [glue, V.shift, along, show ¬ 0 = i by omega]
    | 1 => simp [glue, V.shift, along, show ¬ 1 = i by omega]
    | 2 => simp [glue, V.shift, along, show ¬ 2 = i by omega]
    | j + 3 =>
      by_cases q : j + 3 = i
      · subst q; simp only [glue, along, ite_eq_left, cast_one]; grind
      · simp only [glue, along, ite_eq_right q, hs _ q, cast_zero]; grind

/-! ## Parts: a shape, and a chain of steps that puts it somewhere -/
/-- What is assumed of turning: a cosine and a sine for every angle, whose squares add to one. -/
class Turns (K : Type) [Number K] where
  cos : K → K
  sin : K → K
  one : ∀ a, cos a * cos a + sin a * sin a = 1
variable [Turns K]
inductive Step | shift (x y z : F) | turn (axis : Fin 3) (a : F) | grow (k : F)
deriving Repr, Inhabited
structure Part where
  shape : E
  steps : List Step := []   -- the first is applied first
  look : List F := []       -- colour, polish: whatever a renderer reads
deriving Repr, Inhabited

noncomputable def Step.go (s : Nat → K) (v : V K) : Step → V K
  | .shift x y z => ⟨v.x + x.eval s, v.y + y.eval s, v.z + z.eval s⟩
  | .grow k => ⟨k.eval s * v.x, k.eval s * v.y, k.eval s * v.z⟩
  | .turn 0 a => ⟨v.x, Turns.cos (a.eval s) * v.y - Turns.sin (a.eval s) * v.z, Turns.sin (a.eval s) * v.y + Turns.cos (a.eval s) * v.z⟩
  | .turn 1 a => ⟨Turns.cos (a.eval s) * v.x + Turns.sin (a.eval s) * v.z, v.y, Turns.cos (a.eval s) * v.z - Turns.sin (a.eval s) * v.x⟩
  | .turn 2 a => ⟨Turns.cos (a.eval s) * v.x - Turns.sin (a.eval s) * v.y, Turns.sin (a.eval s) * v.x + Turns.cos (a.eval s) * v.y, v.z⟩
noncomputable def Step.back (s : Nat → K) (v : V K) : Step → V K
  | .shift x y z => ⟨v.x - x.eval s, v.y - y.eval s, v.z - z.eval s⟩
  | .grow k => ⟨(k.eval s)⁻¹ * v.x, (k.eval s)⁻¹ * v.y, (k.eval s)⁻¹ * v.z⟩
  | .turn 0 a => ⟨v.x, Turns.cos (a.eval s) * v.y + Turns.sin (a.eval s) * v.z, Turns.cos (a.eval s) * v.z - Turns.sin (a.eval s) * v.y⟩
  | .turn 1 a => ⟨Turns.cos (a.eval s) * v.x - Turns.sin (a.eval s) * v.z, v.y, Turns.sin (a.eval s) * v.x + Turns.cos (a.eval s) * v.z⟩
  | .turn 2 a => ⟨Turns.cos (a.eval s) * v.x + Turns.sin (a.eval s) * v.y, Turns.cos (a.eval s) * v.y - Turns.sin (a.eval s) * v.x, v.z⟩
noncomputable def Step.size (s : Nat → K) : Step → K | .grow k => k.eval s | _ => 1
noncomputable def goAll (s : Nat → K) : List Step → V K → V K | [], v => v | t :: r, v => goAll s r (t.go s v)
noncomputable def backAll (s : Nat → K) : List Step → V K → V K | [], v => v | t :: r, v => t.back s (backAll s r v)
noncomputable def sizeAll (s : Nat → K) : List Step → K | [] => 1 | t :: r => t.size s * sizeAll s r
/-- The points of a part, in the space it is put in. -/
def Part.solid (a : Part) (s : Nat → K) (v : V K) : Prop := a.shape.solid (glue (backAll s a.steps v) s)

theorem step_back_go (s : Nat → K) (t : Step) (v : V K) (h : t.size s ≠ 0) : t.back s (t.go s v) = v := by
  cases t with
  | shift x y z => apply vext <;> simp only [Step.go, Step.back] <;> grind
  | grow k => simp only [Step.size] at h; apply vext <;> simp only [Step.go, Step.back] <;> grind
  | turn i a =>
    have o := Turns.one (a.eval s)
    match i with | 0 | 1 | 2 => apply vext <;> simp only [Step.go, Step.back] <;> grind
theorem step_go_back (s : Nat → K) (t : Step) (v : V K) (h : t.size s ≠ 0) : t.go s (t.back s v) = v := by
  cases t with
  | shift x y z => apply vext <;> simp only [Step.go, Step.back] <;> grind
  | grow k => simp only [Step.size] at h; apply vext <;> simp only [Step.go, Step.back] <;> grind
  | turn i a =>
    have o := Turns.one (a.eval s)
    match i with | 0 | 1 | 2 => apply vext <;> simp only [Step.go, Step.back] <;> grind
theorem step_dist (s : Nat → K) (t : Step) (v w : V K) : dist (t.go s v) (t.go s w) = t.size s * t.size s * dist v w := by
  cases t with
  | shift x y z => simp only [Step.go, Step.size, dist]; grind
  | grow k => simp only [Step.go, Step.size, dist]; grind
  | turn i a =>
    have o := Turns.one (a.eval s)
    match i with | 0 | 1 | 2 => simp only [Step.go, Step.size, dist]; grind

/-- Every step has a size above zero at these settings. -/
def Sized (s : Nat → K) (l : List Step) : Prop := ∀ t ∈ l, 0 < t.size s
theorem sizeAll_pos (s : Nat → K) (l) (h : Sized s l) : 0 < sizeAll s l := by
  induction l with
  | nil => exact OrderedRing.zero_lt_one
  | cons t r ih => exact OrderedRing.mul_pos (h t (by simp)) (ih fun u m => h u (by simp [m]))
theorem back_go (s : Nat → K) (l) (h : Sized s l) : ∀ v : V K, backAll s l (goAll s l v) = v := by
  induction l with
  | nil => intro v; rfl
  | cons t r ih =>
    intro v; simp only [goAll, backAll, ih fun u m => h u (by simp [m])]
    exact step_back_go s t v (by have := h t (by simp); grind)
theorem go_back (s : Nat → K) (l) (h : Sized s l) : ∀ v : V K, goAll s l (backAll s l v) = v := by
  induction l with
  | nil => intro v; rfl
  | cons t r ih =>
    intro v; simp only [goAll, backAll]
    rw [step_go_back s t _ (by have := h t (by simp); grind)]; exact ih (fun u m => h u (by simp [m])) v
theorem go_dist (s : Nat → K) (l) : ∀ v w : V K, dist (goAll s l v) (goAll s l w) = sizeAll s l * sizeAll s l * dist v w := by
  induction l with
  | nil => intro v w; simp only [goAll, sizeAll]; grind
  | cons t r ih => intro v w; simp only [goAll, sizeAll, ih, step_dist]; grind

/-! ## The kinds -/
/-- A motion of space that multiplies every distance by `k`; undone by `U`. With `k = 1`, a rigid motion. -/
structure Motion (k : K) (T U : V K → V K) : Prop where
  undo : ∀ v, U (T v) = v
  redo : ∀ v, T (U v) = v
  dist : ∀ v w, Geo.dist (T v) (T w) = k * k * Geo.dist v w
/-- Two settings that differ in `i` at most. -/
def OnlyIn (i : Nat) (s u : Nat → K) : Prop := ∀ j, j ≠ i → s j = u j

/-- **Only looks**: the same points are material, whatever `i` is. -/
def OnlyLooks (K) [Number K] [Turns K] (a : Part) (i : Nat) (b : Env) : Prop :=
  ∀ s u : Nat → K, b.has s → b.has u → OnlyIn i s u → ∀ v, a.solid s v ↔ a.solid u v
/-- **Unused**: not even the look changes. -/
def Unused (K) [Number K] [Turns K] (a : Part) (i : Nat) (b : Env) : Prop :=
  OnlyLooks K a i b ∧ ∀ s u : Nat → K, OnlyIn i s u → ∀ f ∈ a.look, f.eval s = f.eval u
/-- **Only places**: one position is a rigid motion of any other. -/
def OnlyPlaces (K) [Number K] [Turns K] (a : Part) (i : Nat) (b : Env) : Prop :=
  ∀ s u : Nat → K, b.has s → b.has u → OnlyIn i s u →
    ∃ T U : V K → V K, Motion 1 T U ∧ ∀ v, a.solid s v ↔ a.solid u (T v)
/-- **Only resizes**: the same with one factor above zero for all distances. -/
def OnlyResizes (K) [Number K] [Turns K] (a : Part) (i : Nat) (b : Env) : Prop :=
  ∀ s u : Nat → K, b.has s → b.has u → OnlyIn i s u →
    ∃ (k : K) (T U : V K → V K), 0 < k ∧ Motion k T U ∧ ∀ v, a.solid s v ↔ a.solid u (T v)

/-- Shown false by reach: two points of the part at one setting are farther apart than any two at another. -/
theorem not_places (a : Part) (i : Nat) (b : Env) (s u : Nat → K) (hs : b.has s) (hu : b.has u) (e : OnlyIn i s u)
    (v w : V K) (hv : a.solid s v) (hw : a.solid s w)
    (far : ∀ x y, a.solid u x → a.solid u y → dist x y < dist v w) : ¬ OnlyPlaces K a i b := by
  intro h; obtain ⟨T, U, m, q⟩ := h s u hs hu e
  have := far _ _ ((q v).1 hv) ((q w).1 hw); rw [m.dist] at this; grind

def Step.free (i : Nat) : Step → Bool
  | .shift x y z => x.free i && y.free i && z.free i | .turn _ a => a.free i | .grow k => k.free i
def Step.sizeFree (i : Nat) : Step → Bool | .grow k => k.free i | _ => true
/-- Sizes stay above zero for every setting in the box. -/
def sized (b : Env) (l : List Step) : Bool := l.all fun | .grow k => decide (0 < k.least b) | _ => true
theorem sized_sound (b : Env) (l) (h : sized b l = true) (s : Nat → K) (hs : b.has s) : Sized s l := by
  intro t m
  have := List.all_eq_true.1 h t m
  cases t with
  | grow k =>
    have := rat_lt (K := K) (of_decide_eq_true this); rw [rat_zero] at this
    have := least_sound k b s hs; simp only [Step.size]; grind
  | _ => exact OrderedRing.zero_lt_one

def checkLooks (a : Part) (i : Nat) : Bool := rides a.shape i (0, 0, 0) && a.steps.all (·.free i)
def checkUnused (a : Part) (i : Nat) : Bool := checkLooks a i && a.look.all (·.free i)
def checkPlaces (a : Part) (i : Nat) (c : Int × Int × Int) (b : Env) : Bool :=
  rides a.shape i c && a.steps.all (·.sizeFree i) && sized b a.steps
def checkResizes (a : Part) (i : Nat) (c : Int × Int × Int) (b : Env) : Bool := rides a.shape i c && sized b a.steps

theorem steps_free (i : Nat) (l : List Step) (h : l.all (·.free i) = true) (s u : Nat → K) (e : OnlyIn i s u) :
    ∀ v, backAll s l v = backAll u l v := by
  induction l with
  | nil => intro v; rfl
  | cons t r ih =>
    intro v; simp only [List.all_cons, Bool.and_eq_true] at h
    simp only [backAll, ih h.2 v]
    cases t with
    | shift x y z =>
      simp only [Step.free, Bool.and_eq_true] at h
      simp only [Step.back, F.free_eval i x h.1.1.1 s u e, F.free_eval i y h.1.1.2 s u e, F.free_eval i z h.1.2 s u e]
    | turn ax a => match ax with | 0 | 1 | 2 => simp only [Step.back, F.free_eval i a h.1 s u e]
    | grow k => simp only [Step.back, F.free_eval i k h.1 s u e]
theorem size_free (i : Nat) (l : List Step) (h : l.all (·.sizeFree i) = true) (s u : Nat → K) (e : OnlyIn i s u) :
    sizeAll s l = sizeAll u l := by
  induction l with
  | nil => rfl
  | cons t r ih =>
    simp only [List.all_cons, Bool.and_eq_true] at h; simp only [sizeAll, ih h.2]
    cases t with
    | grow k => simp only [Step.size, F.free_eval i k h.1 s u e]
    | _ => rfl
theorem shift_zero (v : V K) (t : K) : v.shift t (0, 0, 0) = v := by
  apply vext <;> simp only [V.shift, cast_zero] <;> grind

theorem looks_sound (a : Part) (i : Nat) (b : Env) (h : checkLooks a i = true) : OnlyLooks K a i b := by
  simp only [checkLooks, Bool.and_eq_true] at h
  intro s u _ _ e v
  simp only [Part.solid, E.solid, steps_free i _ h.2 s u e]
  rw [rides_sound _ i _ h.1 s u e, shift_zero]
theorem unused_sound (a : Part) (i : Nat) (b : Env) (h : checkUnused a i = true) : Unused K a i b := by
  simp only [checkUnused, Bool.and_eq_true, List.all_eq_true] at h
  exact ⟨looks_sound a i b h.1, fun s u e f m => F.free_eval i f (h.2 f m) s u e⟩

/-- Undo the steps at one setting, ride along, take the steps at the other. -/
noncomputable def carry (a : Part) (i : Nat) (c : Int × Int × Int) (s u : Nat → K) (v : V K) : V K :=
  goAll u a.steps ((backAll s a.steps v).shift (u i - s i) c)
theorem shift_dist (v w : V K) (t c) : dist (v.shift t c) (w.shift t c) = dist v w := by simp only [dist, V.shift]; grind
theorem back_dist (s : Nat → K) (l) (h : Sized s l) (v w : V K) : sizeAll s l * sizeAll s l * dist (backAll s l v) (backAll s l w) = dist v w := by
  rw [← go_dist, go_back s l h, go_back s l h]
theorem carry_motion (a : Part) (i c) (s u : Nat → K) (hs : Sized s a.steps) (hu : Sized u a.steps) :
    Motion (sizeAll u a.steps * (sizeAll s a.steps)⁻¹) (carry a i c s u) (carry a i c u s) := by
  have z := sizeAll_pos s _ hs
  have sh : ∀ (v : V K) (x y : K), (v.shift (x - y) c).shift (y - x) c = v := by
    intro v x y; apply vext <;> simp only [V.shift] <;> grind
  constructor
  · intro v; simp only [carry, back_go u _ hu, sh, go_back s _ hs]
  · intro v; simp only [carry, back_go s _ hs, sh, go_back u _ hu]
  · intro v w
    simp only [carry, go_dist, shift_dist]
    have := back_dist s _ hs v w
    rw [← this]
    generalize sizeAll s a.steps = r at *; generalize sizeAll u a.steps = q at *
    have : r * r⁻¹ = 1 := Field.mul_inv_cancel (by grind)
    grind
theorem carry_solid (a : Part) (i c) (h : rides a.shape i c = true) (s u : Nat → K) (e : OnlyIn i s u) (hu : Sized u a.steps) (v : V K) :
    a.solid s v ↔ a.solid u (carry a i c s u v) := by
  simp only [Part.solid, E.solid, carry, back_go u _ hu]; rw [rides_sound _ i c h s u e]
theorem places_sound (a : Part) (i c) (b : Env) (h : checkPlaces a i c b = true) : OnlyPlaces K a i b := by
  simp only [checkPlaces, Bool.and_eq_true] at h
  intro s u hs hu e
  have zs := sized_sound b _ h.2 s hs; have zu := sized_sound b _ h.2 u hu
  have m := carry_motion a i c s u zs zu
  have p := sizeAll_pos u _ zu
  rw [size_free i _ h.1.2 s u e, Field.mul_inv_cancel (by grind)] at m
  exact ⟨_, _, m, carry_solid a i c h.1.1 s u e zu⟩
theorem resizes_sound (a : Part) (i c) (b : Env) (h : checkResizes a i c b = true) : OnlyResizes K a i b := by
  simp only [checkResizes, Bool.and_eq_true] at h
  intro s u hs hu e
  have zs := sized_sound b _ h.2 s hs; have zu := sized_sound b _ h.2 u hu
  have ps := sizeAll_pos s _ zs; have pu := sizeAll_pos u _ zu
  exact ⟨_, _, _, OrderedRing.mul_pos pu (Field.IsOrdered.inv_pos_iff.2 ps), carry_motion a i c s u zs zu, carry_solid a i c h.1 s u e zu⟩

/-! A shape written with one length only, and no other number, is resized by that length. -/
def E.pure (i : Nat) : E → Bool
  | .ax j => decide (j < 3) || j == i | .c q => q == 0
  | .add a b | .sub a b | .min a b | .max a b | .hyp a b => a.pure i && b.pure i
theorem pure_evalIn (i : Nat) (k : K) (p : Nat → K) (e : E) (h : e.pure i = true) : e.evalIn k p = e.eval p := by
  induction e with
  | ax _ => rfl
  | c q => simp only [E.pure, beq_iff_eq] at h; subst h; simp only [E.evalIn, E.eval, cast_zero]; grind
  | add a b ha hb | sub a b ha hb | min a b ha hb | max a b ha hb | hyp a b ha hb =>
    simp only [E.pure, Bool.and_eq_true] at h; simp only [E.evalIn, E.eval, ha h.1, hb h.2]
theorem pure_free (i j : Nat) (e : E) (h : e.pure i = true) (hf : e.free [j] = false) : j < 3 ∨ j = i := by
  induction e with
  | ax k => simp [E.pure, E.free] at *; omega
  | c _ => simp [E.free] at hf
  | add a b ha hb | sub a b ha hb | min a b ha hb | max a b ha hb | hyp a b ha hb =>
    simp only [E.pure, E.free, Bool.and_eq_true, Bool.and_eq_false_iff] at *
    rcases hf with q | q
    · exact ha h.1 q
    · exact hb h.2 q
def checkPure (a : Part) (i : Nat) (b : Env) : Bool :=
  decide (3 ≤ i) && a.shape.pure i && a.steps.isEmpty && decide (0 < (b.at i).lo)
theorem pure_sound (a : Part) (i : Nat) (b : Env) (h : checkPure a i b = true) : OnlyResizes K a i b := by
  simp only [checkPure, Bool.and_eq_true, decide_eq_true_eq, List.isEmpty_iff] at h
  obtain ⟨⟨⟨i3, hp⟩, he⟩, hl⟩ := h
  intro s u hs hu _
  have l := rat_lt (K := K) hl; rw [rat_zero] at l
  have ps : 0 < s i := by have := (hs i).1.1; simp only at this; grind
  have pu : 0 < u i := by have := (hu i).1.1; simp only at this; grind
  have ci : s i * (s i)⁻¹ = 1 := Field.mul_inv_cancel (by grind)
  have cu : u i * (u i)⁻¹ = 1 := Field.mul_inv_cancel (by grind)
  have kp : 0 < u i * (s i)⁻¹ := OrderedRing.mul_pos pu (Field.IsOrdered.inv_pos_iff.2 ps)
  have kq : (s i * (u i)⁻¹) * (u i * (s i)⁻¹) = 1 := by grind
  refine ⟨u i * (s i)⁻¹, fun v => ⟨u i * (s i)⁻¹ * v.x, u i * (s i)⁻¹ * v.y, u i * (s i)⁻¹ * v.z⟩,
    fun v => ⟨s i * (u i)⁻¹ * v.x, s i * (u i)⁻¹ * v.y, s i * (u i)⁻¹ * v.z⟩, kp, ⟨?_, ?_, ?_⟩, ?_⟩
  · intro v; apply vext <;> simp only <;> grind
  · intro v; apply vext <;> simp only <;> grind
  · intro v w; simp only [dist]; grind
  · intro v
    simp only [Part.solid, he, backAll, E.solid]
    have := shape_scales (u i * (s i)⁻¹) kp (glue v s) (glue ⟨u i * (s i)⁻¹ * v.x, u i * (s i)⁻¹ * v.y, u i * (s i)⁻¹ * v.z⟩ u) a.shape ?_
    · rw [pure_evalIn i _ _ _ hp] at this; rw [this]
      have := Field.IsOrdered.mul_le_mul_iff_of_pos_left (a := a.shape.eval (glue v s)) (b := 0) kp
      grind
    · intro j hj
      rcases pure_free i j _ hp hj with c | c
      · match j, c with | 0, _ | 1, _ | 2, _ => rfl
      · subst c; rw [glue_far _ _ _ i3, glue_far _ _ _ i3]; grind

/-! A declared kind can be shown false, with two settings. -/
theorem holdsPoint_ticks {b : Env} {s : Array Int} (h : b.holdsPoint (s.map fun x : Int => (x : Rat)) = true) : b.has (tickPoint (K := K) s) := by
  have := holdsPoint_sound (K := K) h
  have e : pointOf (s.map fun x : Int => (x : Rat)) = tickPoint (K := K) s := by
    funext i; unfold pointOf tickPoint
    by_cases c : i < s.size <;> simp [c, Array.getD_eq_getD_getElem?, rat_int, rat_zero, cast_zero]
  rwa [e] at this
/-- One point is material at one setting and air at another, so more than looks changes. -/
theorem not_looks (a : E) (look : List F) (i : Nat) (hi : 3 ≤ i) (b : Env) (p q : Array Int) (h : refuteSlide a i p q = true)
    (hp : b.holdsPoint (p.map fun x : Int => (x : Rat)) = true) (hq : b.holdsPoint (q.map fun x : Int => (x : Rat)) = true) :
    ¬ OnlyLooks K ⟨a, [], look⟩ i b := fun k => by
  obtain ⟨e, x, y⟩ := refuteSlide_sound (K := K) a i p q h
  let v : V K := ⟨tickPoint p 0, tickPoint p 1, tickPoint p 2⟩
  have e1 : glue v (tickPoint p) = tickPoint p := by funext j; match j with | 0 | 1 | 2 | j + 3 => rfl
  have e2 : glue v (tickPoint q) = tickPoint q := by
    funext j; match j with
    | 0 => exact e 0 (by omega) | 1 => exact e 1 (by omega) | 2 => exact e 2 (by omega) | j + 3 => rfl
  have := k _ _ (holdsPoint_ticks hp) (holdsPoint_ticks hq) e v
  simp only [Part.solid, backAll, e1, e2] at this; exact y (this.1 x)
/-- A part that is there at one setting and gone at another was neither placed nor resized. -/
theorem gone_not_resized (a : Part) (i : Nat) (b : Env) (s u : Nat → K) (hs : b.has s) (hu : b.has u) (e : OnlyIn i s u)
    (v : V K) (hv : a.solid s v) (no : ∀ w, ¬ a.solid u w) : ¬ OnlyResizes K a i b := fun h => by
  obtain ⟨_, T, _, _, _, q⟩ := h s u hs hu e; exact no _ ((q v).1 hv)

/-! ## What a kind buys -/
/-- Any way of measuring that does not care where a thing is. Mathlib's volume is meant; that link is not proved here. -/
def Fair (M : (V K → Prop) → K) : Prop :=
  ∀ (S : V K → Prop) (k : K) (T U : V K → V K), 0 < k → Motion k T U → M (fun v => S (U v)) = k * k * k * M S
/-- A setting that only places leaves the volume alone; one that only resizes changes it by the cube. -/
theorem places_volume (M : (V K → Prop) → K) (f : Fair M) (a : Part) (i b) (h : OnlyPlaces K a i b)
    (s u : Nat → K) (hs : b.has s) (hu : b.has u) (e : OnlyIn i s u) : M (a.solid u) = M (a.solid s) := by
  obtain ⟨T, U, m, q⟩ := h s u hs hu e
  have := f (a.solid s) 1 T U OrderedRing.zero_lt_one m
  have e : (fun v => a.solid s (U v)) = a.solid u := by funext v; apply propext; rw [q, m.redo]
  rw [e] at this; grind
theorem resizes_volume (M : (V K → Prop) → K) (f : Fair M) (a : Part) (i b) (h : OnlyResizes K a i b)
    (s u : Nat → K) (hs : b.has s) (hu : b.has u) (e : OnlyIn i s u) : ∃ k, 0 < k ∧ M (a.solid u) = k * k * k * M (a.solid s) := by
  obtain ⟨k, T, U, kp, m, q⟩ := h s u hs hu e
  have := f (a.solid s) k T U kp m
  have e : (fun v => a.solid s (U v)) = a.solid u := by funext v; apply propext; rw [q, m.redo]
  rw [e] at this; exact ⟨k, kp, this⟩

omit [Turns K] in
/-- What stands for a part still does wherever the part is put, and off by `k` times as much if it is scaled by `k`. -/
theorem Represents.placed {M S : V K → Prop} {e k : K} (h : Represents M S e) (hk : 0 ≤ k) {T U : V K → V K} (m : Motion k T U) :
    Represents (fun v => M (U v)) (fun v => S (U v)) (k * e) := by
  have go : ∀ {P : V K → Prop} (v : V K), (∃ w, P w ∧ Geo.dist (U v) w ≤ e*e) → ∃ w, P (U w) ∧ Geo.dist v w ≤ k*e*(k*e) := by
    intro P v ⟨w, a, d⟩
    refine ⟨T w, by rw [m.undo]; exact a, ?_⟩
    have q := m.dist (U v) w; rw [m.redo] at q
    have := OrderedRing.mul_le_mul_of_nonneg_left d (OrderedRing.mul_nonneg hk hk); rw [q]; grind
  exact ⟨OrderedRing.mul_nonneg hk h.room, fun v a => go v (h.filled _ a), fun v a => go v (h.kept _ a),
    fun v a => go (P := fun u => ¬ S u) v (h.empty _ a), fun v a => go (P := fun u => ¬ M u) v (h.open_ _ a)⟩
/-- **A wall, gap or thickness proved on the part's own drawing holds in every pose**, turned or not. -/
theorem apart_placed (a b : E) (l : List Step) (s : Nat → K) (d : K) (h : Sized s l) (one : sizeAll s l = 1)
    (g : Apart d (fun v => a.solid (glue v s)) (fun v => b.solid (glue v s))) :
    Apart d (Part.solid ⟨a, l, []⟩ s) (Part.solid ⟨b, l, []⟩ s) := by
  intro v w hv hw
  have := g _ _ hv hw; have q := back_dist s l h v w; rw [one] at q; grind

/-- A claim whose formula rides along with `i` is proved at one value `t` of it, and holds at all. -/
theorem ride_claim (g : E) (i : Nat) (c) (h : rides g i c = true) (w : Box) (t : Tree) (at_ : Int)
    (ck : check g.norm t (w.setIfInBounds i ⟨at_, at_⟩) = true) (v : V K) (s : Nat → K)
    (hw : Box.has (w.setIfInBounds i ⟨at_, at_⟩) (glue (v.shift ((at_ : K) - s i) c) (put s i (at_ : K)))) :
    g.eval (glue v s) ≤ 0 := by
  rw [rides_sound g i c h s (put s i (at_ : K)) (fun j hj => (put_other s _ hj).symm) v, put_same]
  exact check_sound g t _ ck _ hw

/-- What the checker runs for a claim that rides: one value of `i` stands for all. -/
def Claim.checkRide (rs : List E) (w : Box) (t : Tree) (c : Claim) (i : Nat) (d : Int × Int × Int) (at_ : Int) : Bool :=
  match c.goal with
  | some g => c.gentle && rides (under rs g) i d && Geo.check (under rs g).norm t (w.setIfInBounds i ⟨at_, at_⟩)
  | none => false
theorem ride_under (rs : List E) (w : Box) (t : Tree) (c : Claim) (i d) (at_ : Int) (h : c.checkRide rs w t i d at_ = true)
    (v : V K) (s : Nat → K) (hw : Box.has (w.setIfInBounds i ⟨at_, at_⟩) (glue (v.shift ((at_ : K) - s i) d) (put s i (at_ : K))))
    (hr : ∀ r ∈ rs, r.eval (glue v s) ≤ 0) : c.holdsAt (glue v s) := by
  unfold Claim.checkRide at h
  cases e : c.goal with
  | none => simp [e] at h
  | some g =>
    simp only [e, Bool.and_eq_true] at h
    exact goal_point c g e _ h.1.1 (under_sound _ g rs hr (ride_claim _ i d h.1.2 w t at_ h.2 v s hw))
end Geo

#print axioms Geo.times_eval
#print axioms Geo.toE_eval
#print axioms Geo.root_scale
#print axioms Geo.lesser_scale
#print axioms Geo.greater_scale
#print axioms Geo.lesser_add
#print axioms Geo.greater_add
#print axioms Geo.shape_scales
#print axioms Geo.solid_ignores_units
#print axioms Geo.drift_sound
#print axioms Geo.rides_sound
#print axioms Geo.step_back_go
#print axioms Geo.step_go_back
#print axioms Geo.step_dist
#print axioms Geo.sizeAll_pos
#print axioms Geo.back_go
#print axioms Geo.go_back
#print axioms Geo.go_dist
#print axioms Geo.not_places
#print axioms Geo.sized_sound
#print axioms Geo.steps_free
#print axioms Geo.size_free
#print axioms Geo.shift_zero
#print axioms Geo.looks_sound
#print axioms Geo.unused_sound
#print axioms Geo.shift_dist
#print axioms Geo.back_dist
#print axioms Geo.carry_motion
#print axioms Geo.carry_solid
#print axioms Geo.places_sound
#print axioms Geo.resizes_sound
#print axioms Geo.pure_evalIn
#print axioms Geo.pure_free
#print axioms Geo.pure_sound
#print axioms Geo.holdsPoint_ticks
#print axioms Geo.not_looks
#print axioms Geo.gone_not_resized
#print axioms Geo.places_volume
#print axioms Geo.resizes_volume
#print axioms Geo.Represents.placed
#print axioms Geo.apart_placed
#print axioms Geo.ride_claim
#print axioms Geo.ride_under
