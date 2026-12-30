import Carry
/-! Meshes: corners in whole ticks, and triangles that name three of them, seen from outside against the
clock. When a mesh is closed, what it stands for, and its volume. Core Lean only. -/
namespace Geo
open Lean Grind
attribute [local instance] Ring.intCast Semiring.natCast

/-- A corner, in whole ticks. -/
structure P where
  x : Int
  y : Int
  z : Int
deriving DecidableEq, Repr, Inhabited
structure Mesh where
  corners : Array P
  faces : List (Nat × Nat × Nat)
deriving Repr, Inhabited
def Mesh.corner (m : Mesh) (i : Nat) : P := m.corners.getD i ⟨0, 0, 0⟩
abbrev Edge := Nat × Nat
def sidesOf (f : Nat × Nat × Nat) : List Edge := [(f.1, f.2.1), (f.2.1, f.2.2), (f.2.2, f.1)]
def Mesh.sides (m : Mesh) : List Edge := m.faces.flatMap sidesOf
def flip (e : Edge) : Edge := (e.2, e.1)
/-- **Closed**: every side of a triangle is met by as many that run the other way, and every corner is there. -/
def Mesh.closed (m : Mesh) : Bool :=
  (m.faces.all fun f => decide (f.1 < m.corners.size) && decide (f.2.1 < m.corners.size) && decide (f.2.2 < m.corners.size))
  && m.sides.all fun e => m.sides.count e == m.sides.count (flip e)

/-! ## What closed gives: whatever sides add up to, cancels -/
theorem count_flip (l : List Edge) (e : Edge) : (l.map flip).count e = l.count (flip e) := by
  induction l with
  | nil => rfl
  | cons a l ih =>
    simp only [List.map_cons, List.count_cons, ih]
    have : (flip a == e) = (a == flip e) := by
      obtain ⟨a1, a2⟩ := a; obtain ⟨e1, e2⟩ := e
      rw [Bool.eq_iff_iff]; simp only [flip, beq_iff_eq, Prod.mk.injEq]; exact And.comm
    rw [this]
theorem sides_pair (m : Mesh) (h : m.closed = true) : m.sides.Perm (m.sides.map flip) := by
  simp only [Mesh.closed, Bool.and_eq_true, List.all_eq_true (l := m.sides), beq_iff_eq] at h
  rw [List.perm_iff_count]; intro e; rw [count_flip]
  by_cases c : e ∈ m.sides
  · exact h.2 e c
  · by_cases c' : flip e ∈ m.sides
    · have := h.2 _ c'; exact this.symm
    · rw [List.count_eq_zero_of_not_mem c, List.count_eq_zero_of_not_mem c']
def sumOf {A : Type} (g : A → Int) : List A → Int | [] => 0 | a :: l => g a + sumOf g l
theorem sumOf_perm {A : Type} (g : A → Int) {l r : List A} (h : l.Perm r) : sumOf g l = sumOf g r := by
  induction h with
  | nil => rfl
  | cons _ _ ih => simp only [sumOf, ih]
  | swap a b l => simp only [sumOf]; omega
  | trans _ _ h1 h2 => exact h1.trans h2
theorem sumOf_append {A : Type} (g : A → Int) (l r : List A) : sumOf g (l ++ r) = sumOf g l + sumOf g r := by
  induction l with
  | nil => simp [sumOf]
  | cons a l ih => simp only [List.cons_append, sumOf, ih]; omega
/-- **On a closed mesh, whatever changes sign with the direction of a side adds up to nothing.** -/
theorem closed_cancels (m : Mesh) (h : m.closed = true) (g : Edge → Int) (a : ∀ e, g (flip e) = - g e) : sumOf g m.sides = 0 := by
  have p := sumOf_perm g (sides_pair m h)
  have : ∀ l : List Edge, sumOf g (l.map flip) = - sumOf g l := by
    intro l; induction l with
    | nil => rfl
    | cons b l ih => simp only [List.map_cons, sumOf, ih, a]; omega
  rw [this] at p; omega

/-! ## Volume -/
def P.sub (a b : P) : P := ⟨a.x - b.x, a.y - b.y, a.z - b.z⟩
/-- Six times the volume of the corner that `a`, `b` and `c` make with the origin; below zero if they turn with the clock. -/
def det (a b c : P) : Int := a.x*(b.y*c.z - b.z*c.y) - a.y*(b.x*c.z - b.z*c.x) + a.z*(b.x*c.y - b.y*c.x)
/-- Six times the volume, added up from the point `o`. That it is one: `mesh_volume` in `mathlib/RealInside.lean`. -/
def Mesh.volume6 (m : Mesh) (o : P) : Int :=
  sumOf (fun f => det ((m.corner f.1).sub o) ((m.corner f.2.1).sub o) ((m.corner f.2.2).sub o)) m.faces
/-- **The volume of a closed mesh does not depend on where one adds it up from.** Of an open one it does. -/
theorem volume_anywhere (m : Mesh) (h : m.closed = true) (o : P) : m.volume6 o = m.volume6 ⟨0, 0, 0⟩ := by
  let g : Edge → Int := fun e => det o (m.corner e.1) (m.corner e.2)
  have z := closed_cancels m h g fun e => by simp only [g, flip, det]; grind
  have : ∀ l : List (Nat × Nat × Nat), sumOf (fun f => det ((m.corner f.1).sub o) ((m.corner f.2.1).sub o) ((m.corner f.2.2).sub o)) l =
      sumOf (fun f => det ((m.corner f.1).sub ⟨0,0,0⟩) ((m.corner f.2.1).sub ⟨0,0,0⟩) ((m.corner f.2.2).sub ⟨0,0,0⟩)) l - sumOf g (l.flatMap sidesOf) := by
    intro l; induction l with
    | nil => rfl
    | cons f l ih =>
      simp only [List.flatMap_cons, sumOf_append, sumOf, ih, sidesOf, g]
      generalize m.corner f.1 = a; generalize m.corner f.2.1 = b; generalize m.corner f.2.2 = c
      simp only [det, P.sub]; grind
  unfold Mesh.volume6; rw [this m.faces]; unfold Mesh.sides at z; omega
/-- Turned inside out: closed all the same, and its volume is below zero. That is how it is found. -/
def Mesh.inverted (m : Mesh) : Mesh := ⟨m.corners, m.faces.map fun f => (f.1, f.2.2, f.2.1)⟩
theorem inverted_volume (m : Mesh) (o : P) : m.inverted.volume6 o = - m.volume6 o := by
  have : ∀ l : List (Nat × Nat × Nat), sumOf (fun f => det ((m.corner f.1).sub o) ((m.corner f.2.1).sub o) ((m.corner f.2.2).sub o)) (l.map fun f => (f.1, f.2.2, f.2.1)) =
      - sumOf (fun f => det ((m.corner f.1).sub o) ((m.corner f.2.1).sub o) ((m.corner f.2.2).sub o)) l := by
    intro l; induction l with
    | nil => rfl
    | cons f l ih => simp only [List.map_cons, sumOf, ih]; simp only [det]; grind
  exact this m.faces

/-- The six times of the volume lie between the two. A mesh that is open has none, and one inside out has less than none. -/
def Mesh.weighs (m : Mesh) (least most : Int) : Bool := m.closed && decide (least ≤ m.volume6 ⟨0, 0, 0⟩) && decide (m.volume6 ⟨0, 0, 0⟩ ≤ most)
/-- **What passes has that volume, from wherever it is added up.** -/
theorem weighs_sound (m : Mesh) (least most : Int) (h : m.weighs least most = true) (o : P) : least ≤ m.volume6 o ∧ m.volume6 o ≤ most := by
  simp only [Mesh.weighs, Bool.and_eq_true, decide_eq_true_eq] at h
  rw [volume_anywhere m h.1.1 o]; exact ⟨h.1.2, h.2⟩
/-- What is refused of a closed mesh is outside, from wherever it is added up. -/
theorem weighs_refused (m : Mesh) (c : m.closed = true) (least most : Int) (h : m.weighs least most = false) (o : P) : m.volume6 o < least ∨ most < m.volume6 o := by
  rw [volume_anywhere m c o]
  simp only [Mesh.weighs, c, Bool.true_and, Bool.and_eq_false_iff, decide_eq_false_iff_not] at h
  omega

/-! ## What a mesh stands for -/
variable {K : Type} [Number K]
/-- A corner as seen from `p`. -/
def P.from (a : P) (p : V K) : V K := ⟨(a.x : K) - p.x, (a.y : K) - p.y, (a.z : K) - p.z⟩
def detV (a b c : V K) : K := a.x*(b.y*c.z - b.z*c.y) - a.y*(b.x*c.z - b.z*c.x) + a.z*(b.x*c.y - b.y*c.x)
/-- Does the ray from `p` along `d` leave through this triangle (1), enter through it (-1), or miss it (0)?
It hits when `d` lies between the three corners as seen from `p`, all three sides on one hand. -/
noncomputable def crosses (d : V K) (a b c : V K) : Int :=
  open Classical in
  if 0 < detV d a b ∧ 0 < detV d b c ∧ 0 < detV d c a ∧ 0 < detV a b c then 1
  else if detV d a b < 0 ∧ detV d b c < 0 ∧ detV d c a < 0 ∧ detV a b c < 0 then -1 else 0
noncomputable def Mesh.winds (m : Mesh) (d p : V K) : Int :=
  sumOf (fun f => crosses d ((m.corner f.1).from p) ((m.corner f.2.1).from p) ((m.corner f.2.2).from p)) m.faces
/-- The ray passes no side of the triangle, nor the line it lies on, and does not start on the triangle itself. It may start
elsewhere in its plane, and the triangle may be a mere line, as in many a mesh that a program wrote. -/
def fairFace (d a b c : V K) : Prop := detV d a b ≠ 0 ∧ detV d b c ≠ 0 ∧ detV d c a ≠ 0 ∧
  (detV a b c = 0 → ¬ (0 < detV d a b ∧ 0 < detV d b c ∧ 0 < detV d c a) ∧ ¬ (detV d a b < 0 ∧ detV d b c < 0 ∧ detV d c a < 0))
/-- Counting is fair along this ray. -/
def Mesh.fair (m : Mesh) (d p : V K) : Prop := ∀ f ∈ m.faces, fairFace d ((m.corner f.1).from p) ((m.corner f.2.1).from p) ((m.corner f.2.2).from p)
/-- On a triangle: a mix of its corners, with shares that are not below zero and add up to one. -/
def onFace (a b c p : V K) : Prop := ∃ s t u : K, 0 ≤ s ∧ 0 ≤ t ∧ 0 ≤ u ∧ s + t + u = 1 ∧
  p = ⟨s*a.x + t*b.x + u*c.x, s*a.y + t*b.y + u*c.y, s*a.z + t*b.z + u*c.z⟩
/-- Is there a triangle at this point? -/
def Mesh.skin (m : Mesh) (p : V K) : Prop :=
  ∃ f ∈ m.faces, onFace ((m.corner f.1).from ⟨0, 0, 0⟩) ((m.corner f.2.1).from ⟨0, 0, 0⟩) ((m.corner f.2.2).from ⟨0, 0, 0⟩) p
def V.plus (p : V K) (e : K) (u : V K) : V K := ⟨p.x + e * u.x, p.y + e * u.y, p.z + e * u.z⟩
/-- A region without dents: any two points of it are joined by a straight line in it, and it holds a little of what lies round
each of its points. -/
structure Open (R : V K → Prop) : Prop where
  joined : ∀ p d : V K, R p → R (p.plus 1 d) → ∀ s : K, 0 ≤ s → s ≤ 1 → R (p.plus s d)
  round : ∀ p u : V K, R p → ∃ s : K, 0 < s ∧ ∀ e, 0 < e → e < s → R (p.plus e u)
/-- On a triangle, or left by a fair ray more often than it is entered. -/
def Mesh.counted (m : Mesh) (p : V K) : Prop := m.skin p ∨ ∃ d, m.fair d p ∧ 0 < m.winds d p
/-- **The solid a mesh stands for**: the points that are counted, and those with such points right beside them. From a few points,
such as those in line with a side, no ray is fair. -/
def Mesh.solid (m : Mesh) (p : V K) : Prop := ∀ R, Open R → R p → ∃ q, R q ∧ m.counted q
theorem counted_solid (m : Mesh) (p : V K) (h : m.counted p) : m.solid p := fun _ _ r => ⟨p, r, h⟩
/-- An inverted triangle is left where it was entered. So a mesh inside out holds nothing but its triangles, unless rays disagree. -/
theorem crosses_inverted (d a b c : V K) : crosses d a c b = - crosses d a b c := by
  have e1 : detV d a c = - detV d c a := by simp only [detV]; grind
  have e2 : detV d c b = - detV d b c := by simp only [detV]; grind
  have e3 : detV d b a = - detV d a b := by simp only [detV]; grind
  have e4 : detV a c b = - detV a b c := by simp only [detV]; grind
  unfold crosses; rw [e1, e2, e3, e4]
  generalize detV d a b = x; generalize detV d b c = y; generalize detV d c a = z; generalize detV a b c = w
  clear e1 e2 e3 e4
  by_cases p : 0 < x ∧ 0 < y ∧ 0 < z ∧ 0 < w
  · have q : ¬ (0 < -z ∧ 0 < -y ∧ 0 < -x ∧ 0 < -w) := by grind
    have r : -z < 0 ∧ -y < 0 ∧ -x < 0 ∧ -w < 0 := by grind
    rw [ite_eq_left p, ite_eq_right q, ite_eq_left r]
  · have r : ¬ (-z < 0 ∧ -y < 0 ∧ -x < 0 ∧ -w < 0) := by grind
    rw [ite_eq_right p, ite_eq_right (c := -z < 0 ∧ _) r]
    by_cases q : x < 0 ∧ y < 0 ∧ z < 0 ∧ w < 0
    · rw [ite_eq_left q, ite_eq_left (by grind)]; rfl
    · rw [ite_eq_right q, ite_eq_right (by grind)]; rfl
theorem winds_inverted (m : Mesh) (d p : V K) : m.inverted.winds d p = - m.winds d p := by
  have : ∀ l : List (Nat × Nat × Nat), sumOf (fun f => crosses d ((m.corner f.1).from p) ((m.corner f.2.1).from p) ((m.corner f.2.2).from p)) (l.map fun f => (f.1, f.2.2, f.2.1)) =
      - sumOf (fun f => crosses d ((m.corner f.1).from p) ((m.corner f.2.1).from p) ((m.corner f.2.2).from p)) l := by
    intro l; induction l with
    | nil => rfl
    | cons f l ih => simp only [List.map_cons, sumOf, ih]; rw [crosses_inverted]; omega
  exact this m.faces
/-! ## The same count in whole ticks, which a program can do -/
def crossesAt (d a b c : P) : Int :=
  if 0 < det d a b ∧ 0 < det d b c ∧ 0 < det d c a ∧ 0 < det a b c then 1
  else if det d a b < 0 ∧ det d b c < 0 ∧ det d c a < 0 ∧ det a b c < 0 then -1 else 0
def Mesh.windsAt (m : Mesh) (d p : P) : Int :=
  sumOf (fun f => crossesAt d ((m.corner f.1).sub p) ((m.corner f.2.1).sub p) ((m.corner f.2.2).sub p)) m.faces
def fairFaceAt (d a b c : P) : Bool := det d a b != 0 && det d b c != 0 && det d c a != 0 &&
  (det a b c != 0 || (!(decide (0 < det d a b) && decide (0 < det d b c) && decide (0 < det d c a))
    && !(decide (det d a b < 0) && decide (det d b c < 0) && decide (det d c a < 0))))
def Mesh.fairAt (m : Mesh) (d p : P) : Bool := m.faces.all fun f => fairFaceAt d ((m.corner f.1).sub p) ((m.corner f.2.1).sub p) ((m.corner f.2.2).sub p)
def P.v (a : P) : V K := ⟨a.x, a.y, a.z⟩
theorem from_sub (a p : P) : a.from (p.v : V K) = (a.sub p).v := by simp only [P.from, P.v, P.sub, cast_sub]
theorem det_v (a b c : P) : detV (a.v : V K) b.v c.v = (det a b c : K) := by simp only [detV, det, P.v, cast_add, cast_sub, cast_mul]
theorem cast_sign (n : Int) : (0 < (n : K) ↔ 0 < n) ∧ ((n : K) < 0 ↔ n < 0) ∧ ((n : K) = 0 ↔ n = 0) := by
  have o := OrderedRing.zero_lt_one (R := K)
  rcases Int.lt_trichotomy n 0 with h | h | h
  · have := cast_le (K := K) (show n ≤ -1 by omega); rw [cast_neg, cast_one] at this
    refine ⟨⟨fun _ => ?_, fun _ => ?_⟩, ⟨fun _ => h, fun _ => ?_⟩, ⟨fun _ => ?_, fun _ => ?_⟩⟩ <;> first | omega | (exfalso; grind) | grind
  · subst h; rw [cast_zero]; refine ⟨⟨fun _ => ?_, fun _ => ?_⟩, ⟨fun _ => ?_, fun _ => ?_⟩, ⟨fun _ => rfl, fun _ => rfl⟩⟩ <;> first | omega | (exfalso; grind)
  · have := cast_le (K := K) (show 1 ≤ n by omega); rw [cast_one] at this
    refine ⟨⟨fun _ => h, fun _ => ?_⟩, ⟨fun _ => ?_, fun _ => ?_⟩, ⟨fun _ => ?_, fun _ => ?_⟩⟩ <;> first | omega | (exfalso; grind) | grind
theorem winds_at (m : Mesh) (d p : P) : m.winds (d.v : V K) p.v = m.windsAt d p := by
  have : ∀ a b c : P, crosses (d.v : V K) (a.from p.v) (b.from p.v) (c.from p.v) = crossesAt d (a.sub p) (b.sub p) (c.sub p) := by
    intro a b c
    simp only [crosses, crossesAt, from_sub, det_v, fun n => (cast_sign (K := K) n).1, fun n => (cast_sign (K := K) n).2.1]
  simp only [Mesh.winds, Mesh.windsAt, this]
theorem fair_at (m : Mesh) (d p : P) (f : m.fairAt d p = true) : m.fair (d.v : V K) p.v := fun g hg => by
  have := List.all_eq_true.1 f g hg
  simp only [fairFaceAt, Bool.and_eq_true, Bool.or_eq_true, bne_iff_ne, Bool.not_eq_true', Bool.and_eq_false_iff, decide_eq_false_iff_not] at this
  simp only [fairFace, from_sub, det_v, ne_eq, fun n => (cast_sign (K := K) n).1, fun n => (cast_sign (K := K) n).2.1, fun n => (cast_sign (K := K) n).2.2]
  obtain ⟨⟨⟨h1, h2⟩, h3⟩, h4⟩ := this
  refine ⟨h1, h2, h3, fun z => ?_⟩
  have h4 := h4.resolve_left fun k => k z
  exact ⟨by intro k; omega, by intro k; omega⟩
/-- One fair ray, counted in whole ticks, shows that a point is material. -/
theorem solid_at (m : Mesh) (d p : P) (f : m.fairAt d p = true) (w : 0 < m.windsAt d p) : m.solid (p.v : V K) :=
  counted_solid m _ (.inr ⟨d.v, fair_at m d p f, by rw [winds_at]; exact w⟩)
end Geo
#print axioms Geo.count_flip
#print axioms Geo.sides_pair
#print axioms Geo.sumOf_perm
#print axioms Geo.sumOf_append
#print axioms Geo.closed_cancels
#print axioms Geo.volume_anywhere
#print axioms Geo.inverted_volume
#print axioms Geo.weighs_sound
#print axioms Geo.weighs_refused
#print axioms Geo.counted_solid
#print axioms Geo.crosses_inverted
#print axioms Geo.winds_inverted
#print axioms Geo.from_sub
#print axioms Geo.det_v
#print axioms Geo.cast_sign
#print axioms Geo.winds_at
#print axioms Geo.fair_at
#print axioms Geo.solid_at
