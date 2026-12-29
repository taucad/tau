import Claims
/-! Claims in a model that states rules, such as "the bolt is narrower than the ear", and proof that a
claim is false: one point and one setting, worked out exactly. Core Lean only. -/
namespace Geo
open Lean Grind
attribute [local instance] Ring.intCast Semiring.natCast
variable {K : Type} [Number K]

/-! ## Claims under the rules a model states -/
/-- Where a rule is broken nothing is asked. -/
def under : List E → E → E | [], g => g | r :: l, g => .min (.sub (.c 1) r) (under l g)
theorem under_sound (p : Nat → K) (g : E) : ∀ l : List E, (∀ r ∈ l, r.eval p ≤ 0) → (under l g).eval p ≤ 0 → g.eval p ≤ 0
  | [], _, h => h
  | r :: l, hr, h => by
    simp only [under, E.eval, lesser_le] at h
    have := hr r (by simp); have := one_pos (K := K)
    rcases h with h | h
    · grind
    · exact under_sound p g l (fun r m => hr r (by simp [m])) h
/-- What a claim says about one setting and one point. -/
def Claim.holdsAt (p : Nat → K) : Claim → Prop
  | .solid a => a.solid p | .empty a => ¬ a.solid p | .inside a b => a.solid p → b.solid p
  | .clear a b d => ∀ q, SameSliders p q → a.solid p → b.solid q → ((d : Int) : K) * (d : Int) ≤ dist2 p q [0, 1, 2]
  | _ => True
def Lin.neg (l : Lin) : Lin := ⟨-l.k, l.terms.map fun t => (-t.1, t.2)⟩
/-- A sum may lean on a rule: where `r ≤ 0`, the least of `l` and `l - r` is `l`. What the claim and
the rule share cancels in the second. -/
def relax (r : Lin) : N → N
  | .lin l => .mn (.lin l) (.lin (l.add r.neg)) | .mn a b => .mn (relax r a) (relax r b) | .mx a b => .mx (relax r a) (relax r b)
/-- The claim as it is checked: where a rule is broken nothing is asked, and every sum may lean on every rule. -/
def ruled (rs : List E) (g : N) : N := match rs with
  | [] => g
  | r :: l => match r.norm with
    | .lin k => .mn (.lin (Lin.add ⟨1, []⟩ k.neg)) (relax k (ruled l g))
    | _ => ruled l g
/-- Cuts of a box, for a claim already brought to its form. -/
theorem form_sound (n : N) (t : Tree) : ∀ b, Geo.check n t b = true → ∀ p : Nat → K, b.has p → n.eval p ≤ 0 := by
  induction t with
  | leaf =>
    intro b h p hp
    have q := (N.range_sound n b p hp).2
    simp only [Geo.check, decide_eq_true_eq] at h
    have := cast_le (K := K) h; rw [cast_zero] at this; grind
  | cut i l r hl hr =>
    intro b h p hp
    simp only [Geo.check, Bool.and_eq_true] at h
    rcases cut_cover b i p hp with q | q
    · exact hl _ h.1 p q
    · exact hr _ h.2 p q
def Claim.gentle : Claim → Bool | .clear _ b _ => b.gentle [0, 1, 2] | _ => true
def Claim.checkUnder (rs : List E) (w : Box) (t : Tree) (c : Claim) : Bool :=
  match c.goal with
  | some g => c.gentle && Geo.check (ruled rs g.norm) t w
  | none => false
theorem goal_point (c : Claim) (g : E) (hg : c.goal = some g) (p : Nat → K)
    (hc : c.gentle = true) (h : g.eval p ≤ 0) : c.holdsAt p := by
  have o := one_pos (K := K)
  cases c <;> simp only [Claim.goal, Option.some.injEq, reduceCtorEq] at hg <;> subst hg
  · exact h
  · intro s; simp only [E.eval, E.solid] at *; grind
  · intro s; simp only [E.eval, E.solid, lesser_le] at *; grind
  · intro q s ha hb; simp only [E.eval, E.solid, lesser_le] at *; exact clear_core hc s ha hb (by grind)
theorem lesser_left {a b : K} (h : a ≤ b) : lesser a b = a := by simp only [lesser, h, ite_true]
theorem neg_eval (p : Nat → K) (l : Lin) : l.neg.eval p = - l.eval p := by
  simp only [Lin.neg, Lin.eval, sumT_neg, cast_neg]; grind
theorem add_eval (p : Nat → K) (a b : Lin) : (a.add b).eval p = a.eval p + b.eval p := by
  simp only [Lin.eval, Lin.add, sumT_add, cast_add]; grind
theorem relax_eval (p : Nat → K) (r : Lin) (hr : r.eval p ≤ 0) (n : N) : (relax r n).eval p = n.eval p := by
  induction n with
  | lin l =>
    have e : (l.add r.neg).eval p = l.eval p - r.eval p := by rw [add_eval, neg_eval]; grind
    simp only [relax, N.eval]; rw [e]; exact lesser_left (by grind)
  | mn a b ha hb => simp only [relax, N.eval, ha, hb]
  | mx a b ha hb => simp only [relax, N.eval, ha, hb]
theorem ruled_sound (p : Nat → K) (g : N) : ∀ rs : List E, (∀ r ∈ rs, r.eval p ≤ 0) → (ruled rs g).eval p ≤ 0 → g.eval p ≤ 0
  | [], _, h => h
  | r :: l, hr, h => by
    have h0 := hr r (by simp)
    have ih := ruled_sound p g l fun r m => hr r (by simp [m])
    rw [← norm_eval] at h0
    unfold ruled at h
    split at h
    · rename_i k e
      rw [e] at h0; simp only [N.eval] at h0
      simp only [N.eval, relax_eval p k h0, lesser_le, add_eval, neg_eval] at h
      have o : Lin.eval p ⟨1, []⟩ = (1 : K) := by simp only [Lin.eval, sumT, cast_one]; grind
      have := OrderedRing.zero_lt_one (R := K)
      rcases h with h | h
      · rw [o] at h; grind
      · exact ih h
    · exact ih h
/-- **An accepted claim holds at every setting that obeys the rules.** -/
theorem under_claim (rs : List E) (w : Box) (t : Tree) (c : Claim) (h : c.checkUnder rs w t = true) (p : Nat → K)
    (hp : w.has p) (hr : ∀ r ∈ rs, r.eval p ≤ 0) : c.holdsAt p := by
  unfold Claim.checkUnder at h
  cases e : c.goal with
  | none => simp [e] at h
  | some g =>
    simp only [e, Bool.and_eq_true] at h
    exact goal_point c g e p h.1 (by have := ruled_sound p g.norm rs hr (form_sound _ t w h.2 p hp); rwa [norm_eval] at this)


/-! ## Proof that a claim is false -/
/-- One place and one setting, in whole ticks. -/
def spotOf (s : Array Int) : Box := s.map fun x => ⟨x, x⟩
def tickPoint (s : Array Int) : Nat → K := fun j => ((s.getD j 0 : Int) : K)
/-- At this spot the shape is material, for certain; or it is not, for certain. -/
def E.on (e : E) (s : Array Int) : Bool := decide ((e.range (spotOf s)).hi ≤ 0)
def E.off (e : E) (s : Array Int) : Bool := decide (1 ≤ (e.range (spotOf s)).lo)
def Box.holdsSpot (w : Box) (s : Array Int) : Bool :=
  s.size == w.size && (List.range w.size).all fun i => decide ((w.at i).lo ≤ s.getD i 0) && decide (s.getD i 0 ≤ (w.at i).hi)
theorem spot_has (s : Array Int) : (spotOf s).has (tickPoint (K := K) s) := by
  intro j
  have : (spotOf s).at j = ⟨s.getD j 0, s.getD j 0⟩ := by
    unfold Box.at spotOf; by_cases c : j < s.size <;> simp [c, Array.getD_eq_getD_getElem?]
  rw [this]; simp only [I.has, tickPoint]; grind
theorem on_sound (e : E) (s : Array Int) (h : e.on s = true) : e.solid (tickPoint (K := K) s) := by
  have := (range_sound (K := K) e _ _ (spot_has s)).2; have := cast_le (K := K) (of_decide_eq_true h)
  rw [cast_zero] at this; simp only [E.solid]; grind
theorem off_sound (e : E) (s : Array Int) (h : e.off s = true) : ¬ e.solid (tickPoint (K := K) s) := by
  have := (range_sound (K := K) e _ _ (spot_has s)).1; have := cast_le (K := K) (of_decide_eq_true h)
  have := one_pos (K := K); simp only [E.solid]; grind
theorem holdsSpot_sound (w : Box) (s : Array Int) (h : w.holdsSpot s = true) : w.has (tickPoint (K := K) s) := by
  simp only [Box.holdsSpot, Bool.and_eq_true, List.all_eq_true, List.mem_range, decide_eq_true_eq, beq_iff_eq] at h
  intro i
  by_cases c : i < w.size
  · exact ⟨cast_le (h.2 i c).1, cast_le (h.2 i c).2⟩
  · have e : w.at i = ⟨0, 0⟩ := by unfold Box.at; simp [Array.getD_eq_getD_getElem?, Array.getElem?_eq_none (show w.size ≤ i by omega)]
    have e2 : s.getD i 0 = 0 := by simp [Array.getD_eq_getD_getElem?, Array.getElem?_eq_none (show s.size ≤ i by omega)]
    rw [e]; simp only [I.has, tickPoint, e2]; grind

/-- A claim about single points fails at this spot, which obeys the rules. -/
def refuteClaim (rs : List E) (w : Box) (c : Claim) (s : Array Int) : Bool :=
  w.holdsSpot s && rs.all (·.on s) &&
  (match c with | .solid a => a.off s | .empty a => a.on s | .inside a b => a.on s && b.off s | _ => false)
theorem refuteClaim_sound (rs : List E) (w : Box) (c : Claim) (s : Array Int) (h : refuteClaim rs w c s = true) :
    ∃ p : Nat → K, w.has p ∧ (∀ r ∈ rs, r.eval p ≤ 0) ∧ ¬ c.holdsAt p := by
  simp only [refuteClaim, Bool.and_eq_true, List.all_eq_true] at h
  obtain ⟨⟨hw, hr⟩, hc⟩ := h
  refine ⟨tickPoint s, holdsSpot_sound w s hw, fun r m => on_sound r s (hr r m), ?_⟩
  cases c with
  | solid a => exact off_sound a s hc
  | empty a => exact fun h => h (on_sound a s hc)
  | inside a b => simp only [Bool.and_eq_true] at hc; exact fun h => off_sound b s hc.2 (h (on_sound a s hc.1))
  | _ => cases hc

/-- Two spots at one setting, one in each shape, that are nearer than claimed. -/
def refuteClear (rs : List E) (w : Box) (a b : E) (d : Nat) (s t : Array Int) : Bool :=
  let g (i : Nat) : Int := s.getD i 0 - t.getD i 0
  w.holdsSpot s && w.holdsSpot t && rs.all (·.on s) && a.on s && b.on t
  && (List.range w.size).all (fun i => decide (i < 3) || s.getD i 0 == t.getD i 0)
  && decide (g 0 * g 0 + g 1 * g 1 + g 2 * g 2 < (d : Int) * d)
theorem refuteClear_sound (rs : List E) (w : Box) (a b : E) (d : Nat) (s t : Array Int)
    (h : refuteClear rs w a b d s t = true) : ∃ p q : Nat → K, w.has p ∧ w.has q ∧ SameSliders p q ∧
      (∀ r ∈ rs, r.eval p ≤ 0) ∧ a.solid p ∧ b.solid q ∧ ¬ ((d : Int) : K) * (d : Int) ≤ dist2 p q [0, 1, 2] := by
  simp only [refuteClear, Bool.and_eq_true, List.all_eq_true, List.mem_range, Bool.or_eq_true, decide_eq_true_eq, beq_iff_eq] at h
  obtain ⟨⟨⟨⟨⟨⟨hs, ht⟩, hr⟩, ha⟩, hb⟩, he⟩, hd⟩ := h
  refine ⟨tickPoint s, tickPoint t, holdsSpot_sound w s hs, holdsSpot_sound w t ht, fun i hi => ?_,
    fun r m => on_sound r s (hr r m), on_sound a s ha, on_sound b t hb, ?_⟩
  · have hi : ¬ i < 3 := by simp at hi; omega
    by_cases c : i < w.size
    · have := (he i c).resolve_left hi; simp only [tickPoint, this]
    · simp only [Box.holdsSpot, Bool.and_eq_true, beq_iff_eq] at hs ht
      simp only [tickPoint, Array.getD_eq_getD_getElem?, Array.getElem?_eq_none (show s.size ≤ i by omega), Array.getElem?_eq_none (show t.size ≤ i by omega)]
  · have := cast_le (K := K) (show _ + 1 ≤ _ from hd)
    have o := OrderedRing.zero_lt_one (R := K)
    simp only [cast_add, cast_mul, cast_sub, cast_one] at this
    simp only [dist2, tickPoint]; grind

/-- Two spots that differ in slider `i` alone: material at the first, air at the second. -/
def refuteSlide (a : E) (i : Nat) (s t : Array Int) : Bool :=
  s.size == t.size && (List.range s.size).all (fun j => j == i || s.getD j 0 == t.getD j 0) && a.on s && a.off t
theorem refuteSlide_sound (a : E) (i : Nat) (s t : Array Int) (h : refuteSlide a i s t = true) :
    (∀ j, j ≠ i → tickPoint (K := K) s j = tickPoint t j) ∧ a.solid (tickPoint (K := K) s) ∧ ¬ a.solid (tickPoint (K := K) t) := by
  simp only [refuteSlide, Bool.and_eq_true, List.all_eq_true, List.mem_range, Bool.or_eq_true, beq_iff_eq] at h
  obtain ⟨⟨⟨h1, h2⟩, h3⟩, h4⟩ := h
  refine ⟨fun j hj => ?_, on_sound a s h3, off_sound a t h4⟩
  by_cases c : j < s.size
  · simp only [tickPoint, (h2 j c).resolve_left hj]
  · simp only [tickPoint, Array.getD_eq_getD_getElem?, Array.getElem?_eq_none (show s.size ≤ j by omega), Array.getElem?_eq_none (show t.size ≤ j by omega)]
theorem refuted_grows (w : Box) (a : E) (i : Nat) (s t : Array Int) (h : refuteSlide a i s t = true) (l : s.getD i 0 ≤ t.getD i 0) :
    ¬ (Claim.grows a i).means K w := fun m => by
  obtain ⟨e, x, y⟩ := refuteSlide_sound (K := K) a i s t h; exact y (m _ _ e (cast_le l) x)
theorem refuted_shrinks (w : Box) (a : E) (i : Nat) (s t : Array Int) (h : refuteSlide a i s t = true) (l : t.getD i 0 ≤ s.getD i 0) :
    ¬ (Claim.shrinks a i).means K w := fun m => by
  obtain ⟨e, x, y⟩ := refuteSlide_sound (K := K) a i s t h; exact y (m _ _ (fun j hj => (e j hj).symm) (cast_le l) x)
theorem refuted_ignores (w : Box) (a : E) (i : Nat) (s t : Array Int) (h : refuteSlide a i s t = true) :
    ¬ (Claim.ignores a i).means K w := fun m => by
  obtain ⟨e, x, y⟩ := refuteSlide_sound (K := K) a i s t h; exact y ((m _ _ e).1 x)

/-- What a spot shows is what the claim says, denied. -/
theorem refuted_claim (w : Box) (c : Claim) (s : Array Int) (h : refuteClaim [] w c s = true) : ¬ c.means K w := by
  obtain ⟨p, hp, _, no⟩ := refuteClaim_sound (K := K) [] w c s h
  intro m
  cases c with
  | clear | grows | shrinks | ignores => simp [refuteClaim] at h
  | _ => exact no (m p hp)
theorem refuted_clear (w : Box) (a b : E) (d : Nat) (s t : Array Int) (h : refuteClear [] w a b d s t = true) :
    ¬ (Claim.clear a b d).means K w := by
  obtain ⟨p, q, hp, hq, e, _, ha, hb, no⟩ := refuteClear_sound (K := K) [] w a b d s t h
  exact fun m => no (m p q hp hq e ha hb)
/-- **What is false gets through with no evidence whatever.** -/
theorem false_refused (w : Box) (c : Claim) (h : ¬ c.means K w) (t : Tree) : c.check w t = false := by
  cases e : c.check w t with
  | false => rfl
  | true => exact absurd (claim_sound w t c e) h
end Geo

#print axioms Geo.under_sound
#print axioms Geo.form_sound
#print axioms Geo.goal_point
#print axioms Geo.lesser_left
#print axioms Geo.neg_eval
#print axioms Geo.add_eval
#print axioms Geo.relax_eval
#print axioms Geo.ruled_sound
#print axioms Geo.under_claim
#print axioms Geo.spot_has
#print axioms Geo.on_sound
#print axioms Geo.off_sound
#print axioms Geo.holdsSpot_sound
#print axioms Geo.refuteClaim_sound
#print axioms Geo.refuteClear_sound
#print axioms Geo.refuteSlide_sound
#print axioms Geo.refuted_grows
#print axioms Geo.refuted_shrinks
#print axioms Geo.refuted_ignores
#print axioms Geo.refuted_claim
#print axioms Geo.refuted_clear
#print axioms Geo.false_refused
