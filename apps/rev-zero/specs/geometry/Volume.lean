import Kinds
/-! The volume of a shape beside what a setting does to it and what its author says it is: a setting worked
back from a volume, and a formula held against the shape. Core Lean only. -/
namespace Geo
open Lean Grind Field.NormNum
attribute [local instance] Ring.intCast Semiring.natCast
variable {K : Type} [Number K]

/-! ## A target met by the shape itself, without a formula for its volume -/
def V.at (v : V K) : Nat → K | 0 => v.x | 1 => v.y | _ => v.z
/-- Fits in some box. Only such sets have a volume that is a number. -/
def Bounded (S : V K → Prop) : Prop := ∃ b : Box, ∀ v, S v → ∀ i, i < 3 → (b.at i).has (v.at i)
/-- Measuring space: bigger measures more, a cut adds up, and a box is the product of its sides. -/
structure Measure (M : (V K → Prop) → K) : Prop where
  mono : ∀ S T : V K → Prop, (∀ v, S v → T v) → Bounded T → M S ≤ M T
  split : ∀ (S : V K → Prop) (i : Nat) (m : Int), i < 3 → Bounded S → M S = M (fun v => S v ∧ v.at i ≤ (m : K)) + M (fun v => S v ∧ ¬ v.at i ≤ (m : K))
  cell : ∀ b : Box, b.ok → M (fun v => ∀ i, i < 3 → (b.at i).has (v.at i)) = (b.cells : K)
theorem glue_near (v : V K) (s : Nat → K) (i : Nat) (h : i < 3) : glue v s i = v.at i := by
  match i, h with | 0, _ | 1, _ | 2, _ => rfl
/-- With the settings fixed, measuring space is measuring in the sense of `Claims`. -/
theorem measure_content (M : (V K → Prop) → K) (m : Measure M) (w : Box) (s : Nat → K)
    (hw : ∀ i, 3 ≤ i → ((w.at i).lo : K) = s i ∧ ((w.at i).hi : K) = s i) : Content w (fun S => M (fun v => S (glue v s))) := by
  have fit : ∀ S : (Nat → K) → Prop, (∀ p, S p → w.has p) → Bounded (fun v => S (glue v s)) := fun S h =>
    ⟨w, fun v q i i3 => by have := h _ q i; rwa [glue_near _ s i i3] at this⟩
  constructor
  · intro S T h q; exact m.mono _ _ (fun v => h _) (fit T q)
  · intro S i n hi q
    have := m.split (fun v => S (glue v s)) i n hi (fit S q)
    simpa only [glue_near _ s i hi] using this
  · intro b ok sub
    have lo := sub (fun j => ((b.at j).lo : K)) (fun j => ⟨by grind, cast_le (ok.2 j)⟩)
    have hi := sub (fun j => ((b.at j).hi : K)) (fun j => ⟨cast_le (ok.2 j), by grind⟩)
    rw [← m.cell b ok]; congr 1; funext v; apply propext
    constructor
    · intro h i i3; have := h i; rwa [glue_near _ s i i3] at this
    · intro h i
      by_cases i3 : i < 3
      · rw [glue_near _ s i i3]; exact h i i3
      · rw [glue_far _ _ _ (by omega)]
        have e := hw i (by omega); have l := lo i; have u := hi i
        simp only [I.has] at *; grind
/-- If a wider setting only removes material, one volume above the goal and one below it hold the answer between them. -/
theorem bracket_by_shape (M : (V K → Prop) → K) (m : Measure M) (a : E) (i : Nat) (hi : 3 ≤ i) (r : a.rises true i = true) (R : V K → Prop) (bR : Bounded R)
    (s : Nat → K) (x y goal : K) (hx : goal < M (fun v => R v ∧ a.solid (glue v (put s i x))))
    (hy : M (fun v => R v ∧ a.solid (glue v (put s i y))) < goal) (t : K)
    (ht : M (fun v => R v ∧ a.solid (glue v (put s i t))) = goal) : x < t ∧ t < y := by
  have go : ∀ c d : K, c ≤ d → M (fun v => R v ∧ a.solid (glue v (put s i d))) ≤ M (fun v => R v ∧ a.solid (glue v (put s i c))) := by
    intro c d l; obtain ⟨B, hB⟩ := bR; apply m.mono _ _ ?_ ⟨B, fun v q => hB v q.1⟩
    intro v ⟨hr, h⟩
    refine ⟨hr, ?_⟩
    have := rises_sound i a true r (glue v (put s i c)) (glue v (put s i d)) (fun j hj => ?_) ?_
    · simp only [ite_true, E.solid] at *; grind
    · match j with | 0 | 1 | 2 => rfl | j + 3 => simp only [glue, put_other _ _ hj]
    · rw [glue_far _ _ _ hi, glue_far _ _ _ hi, put_same, put_same]; exact l
  constructor
  · by_cases q : t ≤ x
    · have := go t x q; grind
    · grind
  · by_cases q : y ≤ t
    · have := go y t q; grind
    · grind
/-- The region and the settings, with `i` at `x`. -/
def boxAt (w : Box) (i : Nat) (x : Int) : Box := w.setIfInBounds i ⟨x, x⟩
def shapeAnswer (a : E) (i : Nat) (w : Box) (x y goal : Int) (t u : Tree) : Bool :=
  decide (3 ≤ i) && decide (i < w.size) && a.rises true i && (List.range w.size).all (fun j => decide ((w.at j).lo ≤ (w.at j).hi) && (decide (j < 3) || (w.at j).lo == (w.at j).hi))
  && (match volume a.norm t (boxAt w i x) with | some (l, _) => decide (goal < l) | none => false)
  && (match volume a.norm u (boxAt w i y) with | some (_, h) => decide (h < goal) | none => false)
/-- **The setting that gives this volume, if any, lies between the two.** No formula for the volume is trusted. -/
theorem shape_answer (M : (V K → Prop) → K) (m : Measure M) (a : E) (i : Nat) (w : Box) (x y goal : Int) (t u : Tree)
    (h : shapeAnswer a i w x y goal t u = true) (z : K)
    (hz : M (fun v => (∀ j, j < 3 → (w.at j).has (v.at j)) ∧ a.solid (glue v (put (fun j => ((w.at j).lo : K)) i z))) = (goal : K)) :
    (x : K) < z ∧ z < (y : K) := by
  simp only [shapeAnswer, Bool.and_eq_true, decide_eq_true_eq, List.all_eq_true, List.mem_range, Bool.or_eq_true, beq_iff_eq] at h
  obtain ⟨⟨⟨⟨⟨i3, isz⟩, r⟩, ok⟩, h1⟩, h2⟩ := h
  have lt : ∀ {p q : Int}, p < q → (p : K) < (q : K) := by
    intro p q l; have := cast_le (K := K) (show p + 1 ≤ q by omega); have := OrderedRing.zero_lt_one (R := K)
    rw [cast_add, cast_one] at *; grind
  have out : ∀ j, w.size ≤ j → w.at j = ⟨0, 0⟩ := by
    intro j hj; unfold Box.at; simp [Array.getD_eq_getD_getElem?, Array.getElem?_eq_none hj]
  -- both volumes, read off the shape
  have vol : ∀ (n : Int) (t : Tree) (lo hi : Int), volume a.norm t (boxAt w i n) = some (lo, hi) →
      (lo : K) ≤ M (fun v => (∀ j, j < 3 → (w.at j).has (v.at j)) ∧ a.solid (glue v (put (fun j => ((w.at j).lo : K)) i (n : K)))) ∧
      M (fun v => (∀ j, j < 3 → (w.at j).has (v.at j)) ∧ a.solid (glue v (put (fun j => ((w.at j).lo : K)) i (n : K)))) ≤ (hi : K) := by
    intro n t lo hi hv
    have pts : ∀ j, 3 ≤ j → (((boxAt w i n).at j).lo : K) = put (fun j => ((w.at j).lo : K)) i (n : K) j ∧
        (((boxAt w i n).at j).hi : K) = put (fun j => ((w.at j).lo : K)) i (n : K) j := by
      intro j j3; unfold boxAt; rw [at_set]
      by_cases c : i = j
      · subst c; simp only [isz, and_self, ite_true, put_same]
      · have c' : ¬ (i = j ∧ j < w.size) := fun h => c h.1
        rw [ite_eq_right c', put_other _ _ (fun h => c h.symm)]
        by_cases js : j < w.size
        · have := (ok j js).2; simp only [show ¬ j < 3 by omega, false_or] at this; rw [this]; grind
        · rw [out j (by omega)]; grind
    have okb : (boxAt w i n).ok := by
      refine ⟨by simp [boxAt]; omega, fun j => ?_⟩
      unfold boxAt; rw [at_set]; split
      · exact Int.le_refl _
      · by_cases js : j < w.size
        · exact (ok j js).1
        · rw [out j (by omega)]; exact Int.le_refl _
    have q := volume_sound (measure_content M m (boxAt w i n) _ pts) a t lo hi okb hv
    have e : (fun v : V K => (boxAt w i n).has (glue v (put (fun j => ((w.at j).lo : K)) i (n : K))) ∧ a.solid (glue v (put (fun j => ((w.at j).lo : K)) i (n : K)))) =
        fun v => (∀ j, j < 3 → (w.at j).has (v.at j)) ∧ a.solid (glue v (put (fun j => ((w.at j).lo : K)) i (n : K))) := by
      funext v; apply propext; refine ⟨fun ⟨p, q⟩ => ⟨fun j j3 => ?_, q⟩, fun ⟨p, q⟩ => ⟨fun j => ?_, q⟩⟩
      · have := p j; unfold boxAt at this; rw [at_set, ite_eq_right (by omega), glue_near _ _ _ j3] at this; exact this
      · by_cases j3 : j < 3
        · unfold boxAt; rw [at_set, ite_eq_right (by omega), glue_near _ _ _ j3]; exact p j j3
        · have := pts j (by omega); rw [glue_far _ _ _ (by omega)]; simp only [I.has]; grind
    rw [e] at q; exact q
  split at h1 <;> simp only [decide_eq_true_eq, Bool.false_eq_true] at h1
  split at h2 <;> simp only [decide_eq_true_eq, Bool.false_eq_true] at h2
  rename_i _ l1 _ e1 _ _ l2 e2
  have v1 := (vol _ _ _ _ e1).1; have v2 := (vol _ _ _ _ e2).2
  have g1 := lt h1; have g2 := lt h2
  exact bracket_by_shape M m a i i3 r _ ⟨w, fun _ q => q⟩ _ x y goal (by grind) (by grind) z hz

/-! ## A formula and the shape it is about -/
/-- Settings a shape may not use here, since they are not one whole number of ticks. -/
def loose (b : Env) : List Nat := (List.range b.size).filter fun i => decide (3 ≤ i) && !((b.at i).lo == (b.at i).hi && (b.at i).lo.den == 1)
def spot (R : Box) (b : Env) : Box := (Array.range b.size).map fun i => if i < 3 then R.at i else if (loose b).contains i then ⟨0, 0⟩ else ⟨(b.at i).lo.num, (b.at i).lo.num⟩
def agrees (f : F) (a : E) (R : Box) (b : Env) (t : Tree) (off : Rat) : Bool :=
  decide (3 ≤ b.size) && (List.range 3).all (fun i => decide ((R.at i).lo ≤ (R.at i).hi)) && a.free (loose b)
  && match volume a.norm t (spot R b) with
    | some (lo, hi) => decide ((hi : Rat) - (f.least b) ≤ off) && decide (-(F.least (.sub (.lit 0 {}) f) b) - (lo : Rat) ≤ off)
    | none => false
/-- **The author's formula for a volume is within `off` of the volume of the shape itself.** -/
theorem agrees_sound (M : (V K → Prop) → K) (m : Measure M) (f : F) (a : E) (R : Box) (b : Env) (t : Tree) (off : Rat)
    (h : agrees f a R b t off = true) (p : Nat → K) (hp : b.has p) :
    f.eval p - ofRat off ≤ M (fun v => (∀ i, i < 3 → (R.at i).has (v.at i)) ∧ a.solid (glue v p)) ∧
    M (fun v => (∀ i, i < 3 → (R.at i).has (v.at i)) ∧ a.solid (glue v p)) ≤ f.eval p + ofRat off := by
  simp only [agrees, Bool.and_eq_true, decide_eq_true_eq, List.all_eq_true, List.mem_range] at h
  obtain ⟨⟨⟨b3, r3⟩, fr⟩, h⟩ := h
  have at_spot : ∀ i, i < b.size → (spot R b).at i = if i < 3 then R.at i else if (loose b).contains i then ⟨0, 0⟩ else ⟨(b.at i).lo.num, (b.at i).lo.num⟩ := by
    intro i hi; show (spot R b).getD i ⟨0, 0⟩ = _; simp [spot, Array.getD_eq_getD_getElem?, hi]
  have at_out : ∀ i, b.size ≤ i → (spot R b).at i = ⟨0, 0⟩ := by
    intro i hi; unfold Box.at spot; simp [Array.getD_eq_getD_getElem?, hi]
  let s : Nat → K := fun i => ((spot R b).at i).lo
  have ok : (spot R b).ok := by
    refine ⟨by simp [spot]; exact b3, fun i => ?_⟩
    by_cases c : i < b.size
    · rw [at_spot i c]; split
      · rename_i q; exact r3 i q
      · split <;> exact Int.le_refl _
    · rw [at_out i (by omega)]; exact Int.le_refl _
  have pts : ∀ i, 3 ≤ i → (((spot R b).at i).lo : K) = s i ∧ (((spot R b).at i).hi : K) = s i := by
    intro i i3; refine ⟨rfl, ?_⟩
    show (((spot R b).at i).hi : K) = (((spot R b).at i).lo : K)
    by_cases c : i < b.size
    · rw [at_spot i c, ite_eq_right (by omega)]; split <;> rfl
    · rw [at_out i (by omega)]
  have same : ∀ v : V K, a.eval (glue v p) = a.eval (glue v s) := by
    intro v; refine free_eval (loose b) a fr _ _ fun i hi => ?_
    match i with
    | 0 | 1 | 2 => rfl
    | i + 3 =>
      show p (i + 3) = (((spot R b).at (i + 3)).lo : K)
      by_cases c : i + 3 < b.size
      · rw [at_spot _ c, ite_eq_right (by omega), ite_eq_right (by simpa using hi)]
        simp only [loose, List.mem_filter, List.mem_range, c, true_and, Bool.and_eq_true, decide_eq_true_eq, _root_.not_and,
          show 3 ≤ i + 3 by omega, forall_const, Bool.not_eq_true', Bool.not_eq_false, beq_iff_eq] at hi
        have q := (hp (i + 3)).1; simp only [J.has, ← hi.1] at q
        have e : (ofRat (b.at (i + 3)).lo : K) = ((b.at (i + 3)).lo.num : K) := by
          simp only [ofRat, hi.2]; rw [Semiring.natCast_one]; grind
        rw [e] at q; grind
      · have e : b.at (i + 3) = ⟨0, 0, false⟩ := by unfold Env.at; simp [Array.getD_eq_getD_getElem?, Array.getElem?_eq_none (show b.size ≤ i + 3 by omega)]
        have q := (hp (i + 3)).1; rw [e] at q; simp only [J.has, rat_zero] at q
        rw [at_out _ (by omega), cast_zero]; grind
  split at h
  · rename_i lo hi e
    simp only [Bool.and_eq_true, decide_eq_true_eq] at h
    have vol := volume_sound (measure_content M m (spot R b) s pts) a t lo hi ok e
    have sets : (fun v : V K => (spot R b).has (glue v s) ∧ a.solid (glue v s)) = fun v => (∀ i, i < 3 → (R.at i).has (v.at i)) ∧ a.solid (glue v p) := by
      funext v; apply propext; simp only [E.solid, same v]
      refine ⟨fun ⟨x, y⟩ => ⟨fun i i3 => ?_, y⟩, fun ⟨x, y⟩ => ⟨fun i => ?_, y⟩⟩
      · have := x i; rwa [at_spot i (by omega), ite_eq_left i3, glue_near _ _ _ i3] at this
      · by_cases i3 : i < 3
        · rw [at_spot i (by omega), ite_eq_left i3, glue_near _ _ _ i3]; exact x i i3
        · have q := pts i (by omega); rw [glue_far _ _ _ (by omega)]; simp only [I.has]; grind
    rw [sets] at vol
    have f1 := least_sound f b p hp; have f2 := least_sound (.sub (.lit 0 {}) f) b p hp
    have g1 := rat_le (K := K) h.1; have g2 := rat_le (K := K) h.2
    rw [ofRat_sub, rat_int] at g1; rw [ofRat_sub, rat_int, ofRat_neg] at g2
    simp only [F.eval, rat_zero] at f2
    have v1 := vol.1; have v2 := vol.2
    generalize M _ = z at *
    generalize f.eval p = y at *
    generalize (ofRat off : K) = o at *
    clear same pts sets hp fr r3 at_spot at_out ok e vol h
    constructor <;> grind
  · cases h

/-! ## Choices and counts: case by case -/
theorem every_case {C : Type} (cases : List C) (ok : C → Bool) (means : C → Prop) (sound : ∀ c, ok c = true → means c)
    (h : cases.all ok = true) : ∀ c ∈ cases, means c := fun c m => sound c (List.all_eq_true.1 h c m)
end Geo

#print axioms Geo.glue_near
#print axioms Geo.measure_content
#print axioms Geo.bracket_by_shape
#print axioms Geo.shape_answer
#print axioms Geo.agrees_sound
#print axioms Geo.every_case
