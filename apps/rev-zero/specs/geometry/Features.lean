import Kinds
/-! What a setting leaves alone: how the faces of a shape follow one another, and a hole that stays a hole.
Core Lean only. -/
namespace Geo
open Lean Grind Field.NormNum
attribute [local instance] Ring.intCast Semiring.natCast
variable {K : Type} [Number K]

/-! ## Same features: one setting is a stretch of another -/
/-- Order-keeping and undone by another: stretches a line without tearing or folding it. -/
structure Stretch (g h : K → K) : Prop where
  up : ∀ x y, x < y → g x < g y
  up' : ∀ x y, x < y → h x < h y
  undo : ∀ x, h (g x) = x
  redo : ∀ x, g (h x) = x
/-- **The same features**: any two settings of the whole model differ by a stretch along each axis.
So no hole, slot, step or piece appears, vanishes, splits or merges. -/
def SameFeatures (K) [Number K] (e : E) (b : Box) : Prop :=
  ∀ s u : Nat → K, (∀ i, 3 ≤ i → (b.at i).has (s i)) → (∀ i, 3 ≤ i → (b.at i).has (u i)) →
    ∃ gx hx gy hy gz hz : K → K, Stretch gx hx ∧ Stretch gy hy ∧ Stretch gz hz ∧
      ∀ v, e.solid (glue v s) ↔ e.solid (glue ⟨gx v.x, gy v.y, gz v.z⟩ u)

noncomputable def bend : List (K × K) → K → K
  | [], x => x
  | [(b, c)], x => x - b + c
  | (b, c) :: (b', c') :: r, x =>
    open Classical in if x ≤ b' then c' + (x - b') * ((c' - c) * (b' - b)⁻¹) else bend ((b', c') :: r) x
/-- Both columns climb. -/
def Climb : List (K × K) → Prop
  | [] => True | [_] => True
  | a :: b :: r => a.1 < b.1 ∧ a.2 < b.2 ∧ Climb (b :: r)
theorem climb_swap : ∀ l : List (K × K), Climb l → Climb (l.map fun a => (a.2, a.1))
  | [], h => h | [_], h => h
  | a :: b :: r, h => ⟨h.2.1, h.1, climb_swap (b :: r) h.2.2⟩
theorem bend_head (l : List (K × K)) (a : K × K) (h : Climb (a :: l)) : bend (a :: l) a.1 = a.2 := by
  match l with
  | [] => simp only [bend]; grind
  | b :: r =>
    obtain ⟨h1, h2, _⟩ := h
    have : (b.1 - a.1) * (b.1 - a.1)⁻¹ = 1 := Field.mul_inv_cancel (by grind)
    simp only [bend, ite_eq_left (show a.1 ≤ b.1 by grind)]; grind
theorem bend_up : ∀ l : List (K × K), Climb l → ∀ x y, x < y → bend l x < bend l y
  | [], _, x, y, q => q
  | [a], _, x, y, q => by simp only [bend]; grind
  | a :: b :: r, h, x, y, q => by
    have ih := bend_up (b :: r) h.2.2; have hb := bend_head r b h.2.2
    obtain ⟨h1, h2, _⟩ := h
    have m : 0 < (b.2 - a.2) * (b.1 - a.1)⁻¹ := OrderedRing.mul_pos (by grind) (Field.IsOrdered.inv_pos_iff.2 (by grind))
    simp only [bend]
    generalize (b.2 - a.2) * (b.1 - a.1)⁻¹ = k at *
    by_cases p : y ≤ b.1
    · rw [ite_eq_left p, ite_eq_left (by grind)]
      have := OrderedRing.mul_pos m (show 0 < y - x by grind); grind
    · rw [ite_eq_right p]
      have up := ih b.1 y (by grind)
      by_cases p' : x ≤ b.1
      · rw [ite_eq_left p']; have := OrderedRing.mul_nonneg (show 0 ≤ k by grind) (show 0 ≤ b.1 - x by grind); grind
      · rw [ite_eq_right p']; exact ih x y q
theorem bend_undo : ∀ l : List (K × K), Climb l → ∀ x, bend (l.map fun a => (a.2, a.1)) (bend l x) = x
  | [], _, x => rfl
  | [a], _, x => by simp only [bend, List.map]; grind
  | a :: b :: r, h, x => by
    have ih := bend_undo (b :: r) h.2.2; have hb := bend_head r b h.2.2; have up := bend_up (b :: r) h.2.2 b.1 x
    obtain ⟨h1, h2, _⟩ := h
    have m : 0 < (b.2 - a.2) * (b.1 - a.1)⁻¹ := OrderedRing.mul_pos (by grind) (Field.IsOrdered.inv_pos_iff.2 (by grind))
    have k1 : (b.2 - a.2) * (b.2 - a.2)⁻¹ = 1 := Field.mul_inv_cancel (by grind)
    have k2 : (b.1 - a.1) * (b.1 - a.1)⁻¹ = 1 := Field.mul_inv_cancel (by grind)
    simp only [bend, List.map] at *
    by_cases p : x ≤ b.1
    · rw [ite_eq_left p, ite_eq_left]
      · generalize (b.2 - a.2)⁻¹ = i2 at *; generalize (b.1 - a.1)⁻¹ = i1 at *; grind
      · have := OrderedRing.mul_nonneg (show 0 ≤ (b.2 - a.2) * (b.1 - a.1)⁻¹ by grind) (show 0 ≤ b.1 - x by grind); grind
    · rw [ite_eq_right p, ite_eq_right (by have := up (by grind); grind)]; exact ih x
theorem bend_mem : ∀ l : List (K × K), Climb l → ∀ a ∈ l, bend l a.1 = a.2
  | [], _, a, m => by simp at m
  | [c], _, a, m => by simp at m; subst m; simp only [bend]; grind
  | c :: b :: r, h, a, m => by
    rcases List.mem_cons.1 m with rfl | m'
    · exact bend_head _ _ h
    · have ih := bend_mem (b :: r) h.2.2 a m'
      by_cases p : a.1 ≤ b.1
      · rcases List.mem_cons.1 m' with rfl | m''
        · simp only [bend, ite_eq_left p]; grind
        · exfalso
          have : ∀ (l : List (K × K)) (b : K × K), Climb (b :: l) → ∀ a ∈ l, b.1 < a.1 := by
            intro l; induction l with
            | nil => intro b _ a m; simp at m
            | cons d l ih =>
              intro b h a m
              rcases List.mem_cons.1 m with rfl | m
              · exact h.1
              · have := ih d h.2.2 a m; have := h.1; grind
          have := this r b h.2.2 a m''; grind
      · simp only [bend, ite_eq_right p]; exact ih
theorem bend_stretch (l : List (K × K)) (h : Climb l) : Stretch (bend l) (bend (l.map fun a => (a.2, a.1))) := by
  refine ⟨bend_up l h, bend_up _ (climb_swap l h), bend_undo l h, fun x => ?_⟩
  have := bend_undo _ (climb_swap l h) x
  simpa only [List.map_map, Function.comp_def, List.map_id'] using this

/-- On the same side of zero. -/
def Same (a b : K) : Prop := (a ≤ 0 ↔ b ≤ 0) ∧ (0 ≤ a ↔ 0 ≤ b)
theorem stretch_same {g h : K → K} (s : Stretch g h) {x b b' : K} (e : g b = b') :
    Same (x - b) (g x - b') ∧ Same (b - x) (b' - g x) := by
  have l := s.up x b; have r := s.up b x; rw [e] at l r
  by_cases c : x = b
  · subst c; rw [e]; simp only [Same]; grind
  · have : x < b ∨ b < x := by grind
    rcases this with q | q
    · have := l q; simp only [Same]; grind
    · have := r q; simp only [Same]; grind

/-- One flat face: the sum is an axis less a boundary, or a boundary less an axis. -/
def flat (bs : List Lin) (u : Nat) (l : Lin) : Bool := bs.any fun b =>
  let up := l.add (⟨0, [(-1, .ax u)]⟩ : Lin) |>.add b
  let dn := l.add (⟨0, [(1, .ax u)]⟩ : Lin) |>.add ⟨-b.k, b.terms.map fun t => (-t.1, t.2)⟩
  (up.terms.isEmpty && up.k == 0) || (dn.terms.isEmpty && dn.k == 0)
/-- Made of flat faces across the axes only, each at a boundary in the lists. -/
def boxy (bx bO bz : List Lin) : N → Bool
  | .lin l => flat bx 0 l || flat bO 1 l || flat bz 2 l
  | .mn a b | .mx a b => boxy bx bO bz a && boxy bx bO bz b
def Lin.free (l : Lin) : Bool := l.terms.all fun t => t.2.free [0, 1, 2]
/-- The boundaries stay in order, a tick or more apart, at every setting. -/
def ordered3 (b : Box) : List Lin → Bool
  | [] => true | [l] => l.free
  | l :: m :: r => l.free && decide (((N.lin (l.add ⟨-m.k, m.terms.map fun t => (-t.1, t.2)⟩)).range b).hi ≤ -1) && ordered3 b (m :: r)
def checkFeatures (e : E) (bx bO bz : List Lin) (b : Box) : Bool :=
  ordered3 b bx && ordered3 b bO && ordered3 b bz && boxy bx bO bz e.norm

theorem lin_add (p : Nat → K) (a b : Lin) : (a.add b).eval p = a.eval p + b.eval p := by
  simp only [Lin.eval, Lin.add, sumT_add, cast_add]; grind
theorem lin_neg (p : Nat → K) (b : Lin) : Lin.eval p ⟨-b.k, b.terms.map fun t => (-t.1, t.2)⟩ = - b.eval p := by
  simp only [Lin.eval, sumT_neg, cast_neg]; grind
theorem lin_zero (p : Nat → K) (l : Lin) (h : (l.terms.isEmpty && l.k == 0) = true) : l.eval p = 0 := by
  simp only [Bool.and_eq_true, List.isEmpty_iff, beq_iff_eq] at h
  simp only [Lin.eval, h.1, h.2, sumT, cast_zero]; grind
theorem lin_free (l : Lin) (h : l.free = true) (v w : V K) (s : Nat → K) : l.eval (glue v s) = l.eval (glue w s) := by
  have : ∀ t : List (Int × E), (t.all fun t => t.2.free [0, 1, 2]) = true → sumT (glue v s) t = sumT (glue w s) t := by
    intro t; induction t with
    | nil => intro _; rfl
    | cons a t ih =>
      intro h; simp only [List.all_cons, Bool.and_eq_true] at h
      simp only [sumT, ih h.2]
      rw [free_eval [0, 1, 2] a.2 h.1 (glue v s) (glue w s) fun i hi => ?_]
      match i with
      | 0 | 1 | 2 => simp at hi
      | i + 3 => rfl
  simp only [Lin.eval, this l.terms h]
theorem ordered_climb (b : Box) (s u : Nat → K) (z : V K) (hs : b.has (glue z s)) (hu : b.has (glue z u)) :
    ∀ l : List Lin, ordered3 b l = true → Climb (l.map fun m => (m.eval (glue z s), m.eval (glue z u)))
  | [], _ => trivial | [_], _ => trivial
  | l :: m :: r, h => by
    simp only [ordered3, Bool.and_eq_true, decide_eq_true_eq] at h
    have one := OrderedRing.zero_lt_one (R := K)
    have go : ∀ p : Nat → K, b.has p → l.eval p < m.eval p := by
      intro p hp
      have := (N.range_sound (.lin (l.add ⟨-m.k, m.terms.map fun t => (-t.1, t.2)⟩)) b p hp).2
      simp only [N.eval, lin_add, lin_neg] at this
      have c := cast_le (K := K) h.1.2; rw [cast_neg, cast_one] at c; grind
    exact ⟨go _ hs, go _ hu, ordered_climb b s u z hs hu (m :: r) h.2⟩
theorem ordered_free (b : Box) : ∀ l : List Lin, ordered3 b l = true → ∀ m ∈ l, m.free = true
  | [], _, m, h => by simp at h
  | [l], h, m, q => by simp at q; subst q; exact h
  | l :: k :: r, h, m, q => by
    simp only [ordered3, Bool.and_eq_true] at h
    rcases List.mem_cons.1 q with rfl | q
    · exact h.1.1
    · exact ordered_free b (k :: r) h.2 m q
theorem same_min {a b c d : K} (h1 : Same a c) (h2 : Same b d) : Same (lesser a b) (lesser c d) := by
  simp only [Same, lesser] at *; split <;> split <;> grind
theorem same_max {a b c d : K} (h1 : Same a c) (h2 : Same b d) : Same (greater a b) (greater c d) := by
  simp only [Same, greater] at *; split <;> split <;> grind
theorem flat_same (bs : List Lin) (u : Nat) (l : Lin) (h : flat bs u l = true) (p q : Nat → K) {g g' : K → K} (st : Stretch g g')
    (hq : q u = g (p u)) (hb : ∀ m ∈ bs, g (m.eval p) = m.eval q) : Same (l.eval p) (l.eval q) := by
  obtain ⟨b, m, c⟩ := List.any_eq_true.1 h
  have s := stretch_same st (x := p u) (hb b m)
  simp only [Bool.or_eq_true] at c
  have ax : ∀ (n : Int) (r : Nat → K), Lin.eval r ⟨0, [(n, .ax u)]⟩ = (n : K) * r u := by
    intro n r; simp only [Lin.eval, sumT, E.eval, cast_zero]; grind
  have n1 : ((-1 : Int) : K) = -1 := by rw [cast_neg, cast_one]
  rcases c with c | c
  · have e : ∀ r : Nat → K, l.eval r = r u - b.eval r := by
      intro r; have := lin_zero r _ c; simp only [lin_add, ax, n1] at this; grind
    rw [e, e, hq]; exact s.1
  · have e : ∀ r : Nat → K, l.eval r = b.eval r - r u := by
      intro r; have := lin_zero r _ c; simp only [lin_add, lin_neg, ax, cast_one] at this; grind
    rw [e, e, hq]; exact s.2
/-- **If the boundaries keep their order, the features stay.** This is for boxes. For every formula whose slope does not vanish on its skin:
`formula_structure` in `mathlib/RealShapes.lean`. -/
theorem features_sound (e : E) (bx bO bz : List Lin) (b : Box) (o : ∀ i, i < 3 → (b.at i).lo ≤ (b.at i).hi)
    (h : checkFeatures e bx bO bz b = true) : SameFeatures K e b := by
  simp only [checkFeatures, Bool.and_eq_true] at h
  obtain ⟨⟨⟨hx, hy⟩, hz⟩, hb⟩ := h
  intro s u hs hu
  -- any point of the box does, since boundaries do not depend on it
  let z : V K := ⟨((b.at 0).lo : K), ((b.at 1).lo : K), ((b.at 2).lo : K)⟩
  have inb : ∀ r : Nat → K, (∀ i, 3 ≤ i → (b.at i).has (r i)) → b.has (glue z r) := by
    intro r hr i
    match i with
    | 0 => exact ⟨by simp only [glue, z]; grind, cast_le (o 0 (by omega))⟩
    | 1 => exact ⟨by simp only [glue, z]; grind, cast_le (o 1 (by omega))⟩
    | 2 => exact ⟨by simp only [glue, z]; grind, cast_le (o 2 (by omega))⟩
    | i + 3 => exact hr (i + 3) (by omega)
  let L : List Lin → List (K × K) := fun l => l.map fun m => (m.eval (glue z s), m.eval (glue z u))
  have cx := ordered_climb b s u z (inb s hs) (inb u hu) bx hx
  have cy := ordered_climb b s u z (inb s hs) (inb u hu) bO hy
  have cz := ordered_climb b s u z (inb s hs) (inb u hu) bz hz
  refine ⟨_, _, _, _, _, _, bend_stretch _ cx, bend_stretch _ cy, bend_stretch _ cz, fun v => ?_⟩
  let p := glue v s
  let q := glue ⟨bend (L bx) v.x, bend (L bO) v.y, bend (L bz) v.z⟩ u
  have to : ∀ l : List Lin, ordered3 b l = true → Climb (L l) → ∀ m ∈ l, bend (L l) (m.eval p) = m.eval q := by
    intro l o c m hm
    have f := ordered_free b l o m hm
    have := bend_mem _ c (m.eval (glue z s), m.eval (glue z u)) (List.mem_map.2 ⟨m, hm, rfl⟩)
    simp only [p, q]; rw [lin_free m f v z s, this]; exact lin_free m f _ _ u
  have all : ∀ n : N, boxy bx bO bz n = true → Same (n.eval p) (n.eval q) := by
    intro n; induction n with
    | lin l =>
      intro h; simp only [boxy, Bool.or_eq_true] at h
      rcases h with (h | h) | h
      · exact flat_same bx 0 l h p q (bend_stretch _ cx) rfl (to bx hx cx)
      · exact flat_same bO 1 l h p q (bend_stretch _ cy) rfl (to bO hy cy)
      · exact flat_same bz 2 l h p q (bend_stretch _ cz) rfl (to bz hz cz)
    | mn a c ha hc => intro h; simp only [boxy, Bool.and_eq_true] at h; exact same_min (ha h.1) (hc h.2)
    | mx a c ha hc => intro h; simp only [boxy, Bool.and_eq_true] at h; exact same_max (ha h.1) (hc h.2)
  have := all e.norm hb; rw [norm_eval, norm_eval] at this
  exact this.1

/-! ## A hole that stays a hole, round or not -/
/-- Two accepted claims: a ring is material and its core is not, at every setting.
So there is always a way through, with material all round. It says nothing of what else the part has. -/
theorem hole_stays (body ring core : E) (rs : List E) (w : Box) (t1 t2 : Tree)
    (h1 : (Claim.inside ring body).checkUnder rs w t1 = true) (h2 : (Claim.empty (meet core body)).checkUnder rs w t2 = true)
    (p : Nat → K) (hp : w.has p) (hr : ∀ r ∈ rs, r.eval p ≤ 0) :
    (ring.solid p → body.solid p) ∧ (core.solid p → ¬ body.solid p) := by
  refine ⟨under_claim rs w t1 _ h1 p hp hr, fun c b => ?_⟩
  exact under_claim rs w t2 _ h2 p hp hr ((meet_means core body p).2 ⟨c, b⟩)
end Geo

#print axioms Geo.climb_swap
#print axioms Geo.bend_head
#print axioms Geo.bend_up
#print axioms Geo.bend_undo
#print axioms Geo.bend_mem
#print axioms Geo.bend_stretch
#print axioms Geo.stretch_same
#print axioms Geo.lin_add
#print axioms Geo.lin_neg
#print axioms Geo.lin_zero
#print axioms Geo.lin_free
#print axioms Geo.ordered_climb
#print axioms Geo.ordered_free
#print axioms Geo.same_min
#print axioms Geo.same_max
#print axioms Geo.flat_same
#print axioms Geo.features_sound
#print axioms Geo.hole_stays
