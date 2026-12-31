import Wall
/-! What a claim about a region reads of a mesh: the triangles that reach the region, and how often one point of it is
wound round. Two meshes that agree in those hold the same points of the region, however different they are elsewhere. So a
claim that was proved or refused for the one need not be looked at again for the other. Core Lean only.

The idea: lay the one mesh on the other turned inside out. What they share cancels, and what is left is closed again and
has no triangle in the region. There one ray speaks for every point. -/
namespace Geo
open Lean Grind
attribute [local instance] Ring.intCast Semiring.natCast
variable {K : Type} [Number K]

/-! ## Triangles by their corners alone, whatever list those stand in -/
abbrev Trio := P × P × P
abbrev Lap := P × P
def Mesh.trio (m : Mesh) (f : Nat × Nat × Nat) : Trio := (m.corner f.1, m.corner f.2.1, m.corner f.2.2)
def Mesh.trios (m : Mesh) : List Trio := m.faces.map m.trio
def sidesT (t : Trio) : List Lap := [(t.1, t.2.1), (t.2.1, t.2.2), (t.2.2, t.1)]
def lap (e : Lap) : Lap := (e.2, e.1)
/-- The same triangle, named from its next corner. -/
def Trio.turn (t : Trio) : Trio := (t.2.1, t.2.2, t.1)
/-- The same triangle, seen from its other side. -/
def Trio.back (t : Trio) : Trio := (t.1, t.2.2, t.2.1)
noncomputable def crossesT (d p : V K) (t : Trio) : Int := crosses d (t.1.from p) (t.2.1.from p) (t.2.2.from p)
def fairT (d p : V K) (t : Trio) : Prop := fairFace d (t.1.from p) (t.2.1.from p) (t.2.2.from p)
def onT (p : V K) (t : Trio) : Prop := onFace (t.1.from ⟨0, 0, 0⟩) (t.2.1.from ⟨0, 0, 0⟩) (t.2.2.from ⟨0, 0, 0⟩) p
/-- How much oftener the side runs this way than the other. -/
def tilt (e : Lap) (t : Trio) : Int := ((sidesT t).count e : Int) - ((sidesT t).count (lap e) : Int)

theorem sum_map {A B : Type} (g : B → Int) (f : A → B) (l : List A) : sumOf g (l.map f) = sumOf (fun a => g (f a)) l := by
  induction l with
  | nil => rfl
  | cons a l ih => simp only [List.map_cons, sumOf, ih]
theorem sum_neg {A : Type} (g : A → Int) (l : List A) : sumOf (fun a => - g a) l = - sumOf g l := by
  induction l with
  | nil => rfl
  | cons a l ih => simp only [sumOf, ih]; omega
theorem sum_same {A : Type} {g k : A → Int} (h : ∀ a, g a = k a) (l : List A) : sumOf g l = sumOf k l := by
  rw [show g = k from funext h]
theorem winds_trios (m : Mesh) (d p : V K) : m.winds d p = sumOf (crossesT d p) m.trios := by
  unfold Mesh.trios; rw [sum_map]; rfl
theorem fair_trios (m : Mesh) (d p : V K) : m.fair d p ↔ ∀ t ∈ m.trios, fairT d p t := by
  constructor
  · intro h t k
    obtain ⟨f, hf, e⟩ := List.mem_map.1 k
    rw [← e]; exact h f hf
  · intro h f hf; exact h (m.trio f) (List.mem_map.2 ⟨f, hf, rfl⟩)
theorem skin_trios (m : Mesh) (p : V K) : m.skin p ↔ ∃ t ∈ m.trios, onT p t := by
  unfold Mesh.trios Mesh.skin; simp only [List.mem_map]
  exact ⟨fun ⟨f, hf, h⟩ => ⟨_, ⟨f, hf, rfl⟩, h⟩, fun ⟨t, ⟨f, hf, e⟩, h⟩ => ⟨f, hf, by subst e; exact h⟩⟩

theorem crosses_turned (d p : V K) (t : Trio) : crossesT d p t.turn = crossesT d p t := by
  simp only [crossesT, Trio.turn]
  generalize t.1.from p = a; generalize t.2.1.from p = b; generalize t.2.2.from p = c
  have e : detV b c a = detV a b c := by simp only [detV]; grind
  unfold crosses; rw [e]
  generalize detV d a b = x; generalize detV d b c = y; generalize detV d c a = z; generalize detV a b c = w
  by_cases k : 0 < x ∧ 0 < y ∧ 0 < z ∧ 0 < w
  · rw [ite_eq_left k, ite_eq_left ⟨k.2.1, k.2.2.1, k.1, k.2.2.2⟩]
  · rw [ite_eq_right k, ite_eq_right fun h => k ⟨h.2.2.1, h.1, h.2.1, h.2.2.2⟩]
    by_cases l : x < 0 ∧ y < 0 ∧ z < 0 ∧ w < 0
    · rw [ite_eq_left l, ite_eq_left ⟨l.2.1, l.2.2.1, l.1, l.2.2.2⟩]
    · rw [ite_eq_right l, ite_eq_right fun h => l ⟨h.2.2.1, h.1, h.2.1, h.2.2.2⟩]
theorem crosses_back (d p : V K) (t : Trio) : crossesT d p t.back = - crossesT d p t := crosses_inverted ..
theorem on_turned (p : V K) (t : Trio) : onT p t.turn ↔ onT p t := by
  constructor
  · intro ⟨s, u, v, h1, h2, h3, h4, e⟩
    exact ⟨v, s, u, h3, h1, h2, by grind, by rw [e]; simp only [Trio.turn]; congr 1 <;> grind⟩
  · intro ⟨s, u, v, h1, h2, h3, h4, e⟩
    exact ⟨u, v, s, h2, h3, h1, by grind, by rw [e]; simp only [Trio.turn]; congr 1 <;> grind⟩
theorem on_back (p : V K) (t : Trio) (h : onT p t.back) : onT p t := by
  obtain ⟨s, u, v, h1, h2, h3, h4, e⟩ := h
  exact ⟨s, v, u, h1, h3, h2, by grind, by rw [e]; simp only [Trio.back]; congr 1 <;> grind⟩
theorem fair_back (d p : V K) (t : Trio) (h : fairT d p t) : fairT d p t.back := by
  unfold fairT Trio.back at *
  generalize t.1.from p = a at *; generalize t.2.1.from p = b at *; generalize t.2.2.from p = c at *
  obtain ⟨h1, h2, h3, h4⟩ := h
  have e1 : detV d a c = - detV d c a := by simp only [detV]; grind
  have e2 : detV d c b = - detV d b c := by simp only [detV]; grind
  have e3 : detV d b a = - detV d a b := by simp only [detV]; grind
  have e4 : detV a c b = - detV a b c := by simp only [detV]; grind
  unfold fairFace; rw [e1, e2, e3, e4]
  generalize detV d a b = x at *; generalize detV d b c = y at *; generalize detV d c a = z at *; generalize detV a b c = w at *
  refine ⟨by grind, by grind, by grind, fun n => ?_⟩
  have := h4 (by grind)
  exact ⟨fun k => this.2 ⟨by grind, by grind, by grind⟩, fun k => this.1 ⟨by grind, by grind, by grind⟩⟩
theorem tilt_turned (e : Lap) (t : Trio) : tilt e t.turn = tilt e t := by
  simp only [tilt, sidesT, Trio.turn, List.count_cons, List.count_nil]; omega
theorem lap_beq (a e : Lap) : (lap a == e) = (a == lap e) := by
  obtain ⟨a1, a2⟩ := a; obtain ⟨e1, e2⟩ := e
  rw [Bool.eq_iff_iff]; simp only [lap, beq_iff_eq, Prod.mk.injEq]; exact And.comm
theorem tilt_back (e : Lap) (t : Trio) : tilt e t.back = - tilt e t := by
  have h : ∀ e, (sidesT t.back).count e = (sidesT t).count (lap e) := by
    intro e
    have : sidesT t.back = [lap (t.2.2, t.1), lap (t.2.1, t.2.2), lap (t.1, t.2.1)] := rfl
    rw [this]; simp only [sidesT, List.count_cons, List.count_nil, lap_beq]; omega
  have l : lap (lap e) = e := rfl
  unfold tilt; rw [h, h, l]; omega

/-! ## A mesh from triangles -/
def evened (l : List Trio) : Prop := ∀ e, sumOf (tilt e) l = 0
theorem count_sides (e : Lap) (l : List Trio) : ((l.flatMap sidesT).count e : Int) = sumOf (fun t => ((sidesT t).count e : Int)) l := by
  induction l with
  | nil => rfl
  | cons t l ih => simp only [List.flatMap_cons, List.count_append, sumOf]; omega
theorem tilt_sum (e : Lap) (l : List Trio) : sumOf (tilt e) l = ((l.flatMap sidesT).count e : Int) - ((l.flatMap sidesT).count (lap e) : Int) := by
  rw [count_sides, count_sides]
  induction l with
  | nil => rfl
  | cons t l ih => simp only [sumOf, ih, tilt]; omega
theorem count_lap (l : List Lap) (e : Lap) : (l.map lap).count e = l.count (lap e) := by
  induction l with
  | nil => rfl
  | cons a l ih => simp only [List.map_cons, List.count_cons, ih, lap_beq]
theorem closed_evened (m : Mesh) (h : m.closed = true) : evened m.trios := by
  let g : Edge → Lap := fun e => (m.corner e.1, m.corner e.2)
  have s : m.trios.flatMap sidesT = m.sides.map g := by
    unfold Mesh.trios Mesh.sides
    induction m.faces with
    | nil => rfl
    | cons f l ih => simp only [List.map_cons, List.flatMap_cons, List.map_append, ih]; rfl
  intro e
  rw [tilt_sum, s, ← count_lap]
  have p := (sides_pair m h).map g
  rw [show (m.sides.map flip).map g = (m.sides.map g).map lap by simp only [List.map_map]; rfl] at p
  rw [p.count_eq]; omega
def cornersT (l : List Trio) : List P := l.flatMap fun t => [t.1, t.2.1, t.2.2]
/-- The triangles with their corners in one list. -/
def knit (l : List Trio) : Mesh :=
  ⟨(cornersT l).toArray, l.map fun t => ((cornersT l).idxOf t.1, (cornersT l).idxOf t.2.1, (cornersT l).idxOf t.2.2)⟩
theorem in_corners (l : List Trio) (t : Trio) (h : t ∈ l) : t.1 ∈ cornersT l ∧ t.2.1 ∈ cornersT l ∧ t.2.2 ∈ cornersT l :=
  ⟨List.mem_flatMap.2 ⟨t, h, by simp⟩, List.mem_flatMap.2 ⟨t, h, by simp⟩, List.mem_flatMap.2 ⟨t, h, by simp⟩⟩
theorem knit_corner (l : List Trio) (p : P) (h : p ∈ cornersT l) : (knit l).corner ((cornersT l).idxOf p) = p := by
  have := List.idxOf_lt_length_of_mem h
  simp [knit, Mesh.corner, Array.getD, this]
theorem knit_tris (l : List Trio) : (knit l).trios = l := by
  have : ∀ t ∈ l, (knit l).trio ((cornersT l).idxOf t.1, (cornersT l).idxOf t.2.1, (cornersT l).idxOf t.2.2) = t := by
    intro t h
    have k := in_corners l t h
    simp only [Mesh.trio, knit_corner l _ k.1, knit_corner l _ k.2.1, knit_corner l _ k.2.2]
  unfold Mesh.trios
  rw [show (knit l).faces = l.map fun t => ((cornersT l).idxOf t.1, (cornersT l).idxOf t.2.1, (cornersT l).idxOf t.2.2) from rfl, List.map_map]
  exact (List.map_congr_left this).trans (List.map_id l)
theorem knit_closed (l : List Trio) (h : evened l) : (knit l).closed = true := by
  let g : Lap → Edge := fun e => ((cornersT l).idxOf e.1, (cornersT l).idxOf e.2)
  have s : (knit l).sides = (l.flatMap sidesT).map g := by
    unfold Mesh.sides knit; simp only [g]
    generalize cornersT l = c
    clear h g
    induction l with
    | nil => rfl
    | cons f l ih => simp only [List.map_cons, List.flatMap_cons, List.map_append, ih]; rfl
  have p : (l.flatMap sidesT).Perm ((l.flatMap sidesT).map lap) := by
    rw [List.perm_iff_count]; intro e; rw [count_lap]
    have := h e; rw [tilt_sum] at this; omega
  have q := p.map g
  rw [show ((l.flatMap sidesT).map lap).map g = ((l.flatMap sidesT).map g).map flip by simp only [List.map_map]; rfl, ← s] at q
  simp only [Mesh.closed, Bool.and_eq_true, List.all_eq_true, decide_eq_true_eq, beq_iff_eq]
  refine ⟨fun f hf => ?_, fun e _ => by rw [← count_flip]; exact q.count_eq e⟩
  obtain ⟨t, ht, e⟩ := List.mem_map.1 hf
  have k := in_corners l t ht
  subst e
  have size : (knit l).corners.size = (cornersT l).length := rfl
  rw [size]
  exact ⟨⟨List.idxOf_lt_length_of_mem k.1, List.idxOf_lt_length_of_mem k.2.1⟩, List.idxOf_lt_length_of_mem k.2.2⟩

/-! ## Two meshes that agree in a region -/
/-- A fair ray does not start on a triangle. -/
theorem fairT_off (d a b c : V K) (f : fairFace d a b c) (s t u : K) (h1 : 0 ≤ s) (h2 : 0 ≤ t) (h3 : 0 ≤ u) (h4 : s + t + u = 1)
    (ex : s*a.x + t*b.x + u*c.x = 0) (ey : s*a.y + t*b.y + u*c.y = 0) (ez : s*a.z + t*b.z + u*c.z = 0) : False := by
  obtain ⟨n1, n2, n3, n4⟩ := f
  have e1 : t * detV d a b = u * detV d c a := by simp only [detV]; grind
  have e2 : u * detV d b c = s * detV d a b := by simp only [detV]; grind
  have e3 : s * detV d c a = t * detV d b c := by simp only [detV]; grind
  have o1 : s * detV a b c = 0 := by simp only [detV]; grind
  have o2 : t * detV a b c = 0 := by simp only [detV]; grind
  have o3 : u * detV a b c = 0 := by simp only [detV]; grind
  have flat : detV a b c = 0 := by
    have : (s + t + u) * detV a b c = 0 := by grind
    rw [h4] at this; grind
  have g := n4 flat
  clear ex ey ez o1 o2 o3 n4 flat
  generalize detV d a b = x at *; generalize detV d b c = y at *; generalize detV d c a = z at *
  have hs : 0 < s := by
    refine Classical.byContradiction fun k => ?_
    have : s = 0 := by grind
    subst this
    have : u = 0 := by have : u * y = 0 := by grind
                       grind
    have : t = 0 := by have : t * y = 0 := by grind
                       grind
    grind
  have ht : 0 < t := by
    refine Classical.byContradiction fun k => ?_
    have : t = 0 := by grind
    subst this
    have : s * z = 0 := by grind
    grind
  have hu : 0 < u := by
    refine Classical.byContradiction fun k => ?_
    have : u = 0 := by grind
    subst this
    have : s * x = 0 := by grind
    grind
  rcases sg_cases x with ⟨k, _⟩ | ⟨k, _⟩ | ⟨k, _⟩
  · have m1 := OrderedRing.mul_pos ht k; have m2 := OrderedRing.mul_pos hs k
    refine g.1 ⟨k, Classical.byContradiction fun c => ?_, Classical.byContradiction fun c => ?_⟩
    · have := OrderedRing.mul_nonneg h3 (show 0 ≤ -y by grind); grind
    · have := OrderedRing.mul_nonneg h3 (show 0 ≤ -z by grind); grind
  · have m1 := OrderedRing.mul_pos ht (show 0 < -x by grind); have m2 := OrderedRing.mul_pos hs (show 0 < -x by grind)
    refine g.2 ⟨k, Classical.byContradiction fun c => ?_, Classical.byContradiction fun c => ?_⟩
    · have := OrderedRing.mul_nonneg h3 (show 0 ≤ y by grind); grind
    · have := OrderedRing.mul_nonneg h3 (show 0 ≤ z by grind); grind
  · exact n1 k
theorem fair_no_skin (m : Mesh) (d p : V K) (f : m.fair d p) : ¬ m.skin p := by
  intro ⟨g, hg, s, t, u, h1, h2, h3, h4, e⟩
  refine fairT_off d _ _ _ (f g hg) s t u h1 h2 h3 h4 ?_ ?_ ?_ <;>
    (simp only [P.from] at e ⊢; have ex := congrArg V.x e; have ey := congrArg V.y e; have ez := congrArg V.z e; simp only at ex ey ez
     have : s = 1 - t - u := by grind
     subst this; grind)
/-- The ray that is fair from `w` passes no side when it starts close enough to `x`, on the way to `w`. -/
theorem passes_none (m : Mesh) (w e x : V K) (fw : m.fair e w) : ∃ s : K, 0 < s ∧ ∀ c, 0 < c → c < s → ¬ m.skin (x.plus c (w.plus (-1) x)) →
    m.fair e (x.plus c (w.plus (-1) x)) := by
  obtain ⟨s, hs, k⟩ := a_while m.faces (fun f c => detV e ((m.corner f.1).from (x.plus c (w.plus (-1) x))) ((m.corner f.2.1).from (x.plus c (w.plus (-1) x))) ≠ 0 ∧
      detV e ((m.corner f.2.1).from (x.plus c (w.plus (-1) x))) ((m.corner f.2.2).from (x.plus c (w.plus (-1) x))) ≠ 0 ∧
      detV e ((m.corner f.2.2).from (x.plus c (w.plus (-1) x))) ((m.corner f.1).from (x.plus c (w.plus (-1) x))) ≠ 0) fun f hf => by
    obtain ⟨a1, a2, a3, _⟩ := fw f hf
    have side : ∀ a b : P, detV e (a.from w) (b.from w) ≠ 0 → ∃ m : K, 0 < m ∧ ∀ c, 0 < c → c < m →
        detV e (a.from (x.plus c (w.plus (-1) x))) (b.from (x.plus c (w.plus (-1) x))) ≠ 0 := by
      intro a b k
      have line : ∀ c, detV e (a.from (x.plus c (w.plus (-1) x))) (b.from (x.plus c (w.plus (-1) x)))
          = detV e (a.from x) (b.from x) + c * (detV e (a.from w) (b.from w) - detV e (a.from x) (b.from x)) := by
        intro c; simp only [detV, P.from, V.plus]; grind
      obtain ⟨m, hm, l⟩ := leaves (detV e (a.from x) (b.from x)) (detV e (a.from w) (b.from w) - detV e (a.from x) (b.from x)) (by grind)
      exact ⟨m, hm, fun c h1 h2 => by rw [line]; exact l c h1 h2⟩
    exact two_whiles (side _ _ a1) (two_whiles (side _ _ a2) (side _ _ a3))
  exact ⟨s, hs, fun c h1 h2 o => fair_free m e _ o (k c h1 h2)⟩
/-- Where each of two meshes has a fair ray, there is one that is fair for both. -/
theorem fair_both (A B : Mesh) (d e p : V K) (fa : A.fair d p) (fb : B.fair e p) : ∃ g : V K, A.fair g p ∧ B.fair g p := by
  obtain ⟨s, hs, k⟩ := two_whiles (fair_near A d p e fa) (a_while B.faces (fun f c => detV (d.plus c e) ((B.corner f.1).from p) ((B.corner f.2.1).from p) ≠ 0 ∧
      detV (d.plus c e) ((B.corner f.2.1).from p) ((B.corner f.2.2).from p) ≠ 0 ∧
      detV (d.plus c e) ((B.corner f.2.2).from p) ((B.corner f.1).from p) ≠ 0) fun f hf => by
    obtain ⟨a1, a2, a3, _⟩ := fb f hf
    have side : ∀ a b : V K, detV e a b ≠ 0 → ∃ m : K, 0 < m ∧ ∀ c, 0 < c → c < m → detV (d.plus c e) a b ≠ 0 := by
      intro a b k
      obtain ⟨m, hm, l⟩ := leaves (detV d a b) (detV e a b) (.inr k)
      refine ⟨m, hm, fun c h1 h2 => ?_⟩
      have := l c h1 h2
      rwa [show detV (d.plus c e) a b = detV d a b + c * detV e a b by simp only [detV, V.plus]; grind]
    exact two_whiles (side _ _ a1) (two_whiles (side _ _ a2) (side _ _ a3)))
  have ik := half_way s hs
  obtain ⟨g1, g2⟩ := k _ ik.1 ik.2
  exact ⟨_, g1, fair_free B _ p (fair_no_skin B e p fb) g2⟩

/-- What is left when `B`, turned inside out, is laid on `A`: closed, and it counts the difference of the two. -/
structure Rest (K : Type) [Number K] (A B D : Mesh) : Prop where
  closed : D.closed = true
  winds : ∀ d p : V K, D.winds d p = A.winds d p - B.winds d p
  fair : ∀ d p : V K, A.fair d p → B.fair d p → D.fair d p
/-- A place in the region from which both count the same. -/
def Agree (D : Mesh) (R : V K → Prop) : Prop := ∃ w e : V K, R w ∧ D.fair e w ∧ D.winds e w = 0
theorem agree_start (A B D : Mesh) (hA : A.closed = true) (hB : B.closed = true) (r : Rest K A B D) (R : V K → Prop) (w d e : V K) (hw : R w)
    (fa : A.fair d w) (fb : B.fair e w) (n : A.winds d w = B.winds e w) : Agree D R := by
  obtain ⟨g, ga, gb⟩ := fair_both A B d e w fa fb
  exact ⟨w, g, hw, r.fair g w ga gb, by rw [r.winds, winds_any A hA g d w ga fa, winds_any B hB g e w gb fb]; omega⟩
/-- From one region to another that shares a point with it. -/
theorem agree_on (D : Mesh) (hD : D.closed = true) (R S : V K → Prop) (oR : Open R) (oS : Open S) (free : ∀ p, R p → ¬ D.skin p)
    (a : Agree D R) (x : V K) (hR : R x) (hS : S x) : Agree D S := by
  obtain ⟨w, e, hw, fw, n⟩ := a
  obtain ⟨k, hk, near⟩ := two_whiles (passes_none D w e x fw) ((oR.both oS).round x (w.plus (-1) x) ⟨hR, hS⟩)
  have ik := half_way k hk
  obtain ⟨go, iR, iS⟩ := near _ ik.1 ik.2
  have f := go (free _ iR)
  exact ⟨_, e, iS, f, by rw [winds_all D hD R oR free w e hw fw _ e iR f]; exact n⟩
/-- **Where two meshes agree in one point and in the triangles that reach a region, a point of it that is material in the
one is material in the other.** -/
theorem agree_solid (A B D : Mesh) (hA : A.closed = true) (r : Rest K A B D) (R : V K → Prop) (o : Open R)
    (free : ∀ p, R p → ¬ D.skin p) (skin : ∀ p, R p → (A.skin p ↔ B.skin p)) (a : Agree D R) (v e : V K) (fv : B.fair e v)
    (x : V K) (hx : R x) (s : A.solid x) : B.solid x := by
  intro S oS hS
  obtain ⟨q, ⟨hR, hS⟩, c⟩ := s _ (o.both oS) ⟨hx, hS⟩
  rcases c with c | ⟨d, fq, n⟩
  · exact ⟨q, hS, .inl ((skin q hR).1 c)⟩
  obtain ⟨k, hk, near⟩ := two_whiles (winds_near A d q (v.plus (-1) q) fq) (two_whiles (passes_none B v e q fv) ((o.both oS).round q (v.plus (-1) q) ⟨hR, hS⟩))
  have ik := half_way k hk
  obtain ⟨⟨fa, na⟩, go, iR, iS⟩ := near _ ik.1 ik.2
  generalize q.plus (k * (2 : K)⁻¹) (v.plus (-1) q) = p at *
  by_cases sk : B.skin p
  · exact ⟨p, iS, .inl sk⟩
  obtain ⟨g, ga, gb⟩ := fair_both A B d e p fa (go sk)
  obtain ⟨w, e', hw, fw, nw⟩ := a
  have z := winds_all D r.closed R o free w e' hw fw p g iR (r.fair g p ga gb)
  rw [nw, r.winds, winds_any A hA g d p ga fa, na] at z
  exact ⟨p, iS, .inr ⟨g, gb, by omega⟩⟩

/-! ## What is read -/
def P.le (a b : P) : Bool := if a.x == b.x then (if a.y == b.y then decide (a.z ≤ b.z) else decide (a.y ≤ b.y)) else decide (a.x ≤ b.x)
/-- Named from its least corner, so that it does not matter from which one a kernel began. -/
def Trio.first (t : Trio) : Trio := if t.1.le t.2.1 && t.1.le t.2.2 then t else if t.2.1.le t.2.2 then t.turn else t.turn.turn
def Trio.le (s t : Trio) : Bool :=
  if s.1 = t.1 then (if s.2.1 = t.2.1 then s.2.2.le t.2.2 else s.2.1.le t.2.1) else s.1.le t.1
/-- The plane `n` keeps the triangle out of the region, or it is all in the hole. -/
def Zone.out (z : Zone) (hole : Option Int) (n : P) (t : Trio) : Bool :=
  match hole with
  | none => z.parted n t.1 t.2.1 t.2.2
  | some h => z.missed h n t.1 t.2.1 t.2.2
/-- The triangles that no plane keeps out. A bad plane only leaves one more in. -/
def Mesh.near (m : Mesh) (z : Zone) (hole : Option Int) (planes : List P) : List Trio :=
  ((m.trios.zip planes).filter fun f => !z.out hole f.2 f.1).map (·.1)
/-- **All that a claim about a region reads of a mesh.** -/
structure Reads where
  zone : Zone
  hole : Option Int
  /-- A point of the region, and how often it is wound round. Whether it is inside is not enough: a point can be in two bodies at once. -/
  «at» : P
  winds : Int
  faces : List Trio
/-- `d` is any fair ray from the point. An open mesh reads as nothing, and so does a point without a fair ray. -/
def Mesh.reads (m : Mesh) (z : Zone) (hole : Option Int) (planes : List P) (w d : P) : Option Reads :=
  if m.closed && decide (m.faces.length ≤ planes.length) && z.holds w && m.fairAt d w then
    some ⟨z, hole, w, m.windsAt d w, ((m.near z hole planes).map Trio.first).mergeSort Trio.le⟩
  else none

theorem first_same {A : Type} (f : Trio → A) (h : ∀ t : Trio, f t.turn = f t) (t : Trio) : f t.first = f t := by
  unfold Trio.first; split
  · rfl
  · split
    · exact h t
    · rw [h, h]
/-- The ones that reach the region, and the rest. -/
def Mesh.far (m : Mesh) (z : Zone) (hole : Option Int) (planes : List P) : List Trio :=
  ((m.trios.zip planes).filter fun f => z.out hole f.2 f.1).map (·.1)
theorem near_far_sum (m : Mesh) (z : Zone) (hole : Option Int) (planes : List P) (h : m.faces.length ≤ planes.length) (g : Trio → Int) :
    sumOf g m.trios = sumOf g (m.near z hole planes) + sumOf g (m.far z hole planes) := by
  have e : m.trios = (m.trios.zip planes).map (·.1) := (List.map_fst_zip (by simpa [Mesh.trios] using h)).symm
  conv => lhs; rw [e]
  unfold Mesh.near Mesh.far
  induction m.trios.zip planes with
  | nil => rfl
  | cons f l ih =>
    simp only [List.map_cons, sumOf, List.filter_cons]
    cases z.out hole f.2 f.1 <;> simp only [Bool.not_true, Bool.not_false, Bool.false_eq_true, ite_true, ite_false, List.map_cons, sumOf] <;> omega
theorem near_far_mem (m : Mesh) (z : Zone) (hole : Option Int) (planes : List P) (h : m.faces.length ≤ planes.length) (t : Trio) :
    t ∈ m.trios ↔ t ∈ m.near z hole planes ∨ t ∈ m.far z hole planes := by
  have e : m.trios = (m.trios.zip planes).map (·.1) := (List.map_fst_zip (by simpa [Mesh.trios] using h)).symm
  conv => lhs; rw [e]
  unfold Mesh.near Mesh.far
  simp only [List.mem_map, List.mem_filter, Bool.not_eq_true']
  constructor
  · intro ⟨f, hf, e⟩
    cases c : z.out hole f.2 f.1
    · exact .inl ⟨f, ⟨hf, c⟩, e⟩
    · exact .inr ⟨f, ⟨hf, c⟩, e⟩
  · intro h
    rcases h with ⟨f, ⟨hf, _⟩, e⟩ | ⟨f, ⟨hf, _⟩, e⟩ <;> exact ⟨f, hf, e⟩
theorem far_out (m : Mesh) (z : Zone) (hole : Option Int) (planes : List P) (t : Trio) (h : t ∈ m.far z hole planes) : ∃ n, z.out hole n t = true := by
  obtain ⟨f, hf, e⟩ := List.mem_map.1 h
  subst e; exact ⟨f.2, (List.mem_filter.1 hf).2⟩
/-- The rest of the one, and the rest of the other turned inside out. -/
def leftOver (A B : Mesh) (z : Zone) (hole : Option Int) (pa pb : List P) : Mesh := knit (A.far z hole pa ++ (B.far z hole pb).map Trio.back)

/-- What two meshes have to share, as it is taken from what they read. -/
structure Shared (A B : Mesh) (z : Zone) (hole : Option Int) (pa pb : List P) (w d e : P) : Prop where
  closedA : A.closed = true
  closedB : B.closed = true
  longA : A.faces.length ≤ pa.length
  longB : B.faces.length ≤ pb.length
  holds : z.holds w = true
  fairA : A.fairAt d w = true
  fairB : B.fairAt e w = true
  winds : A.windsAt d w = B.windsAt e w
  near : ((A.near z hole pa).map Trio.first).Perm ((B.near z hole pb).map Trio.first)
theorem reads_shared (A B : Mesh) (z : Zone) (hole : Option Int) (pa pb : List P) (w d e : P) (r : Reads)
    (ha : A.reads z hole pa w d = some r) (hb : B.reads z hole pb w e = some r) : Shared A B z hole pa pb w d e := by
  unfold Mesh.reads at ha hb
  split at ha
  case isFalse => cases ha
  split at hb
  case isFalse => cases hb
  rename_i c1 c2
  simp only [Bool.and_eq_true, decide_eq_true_eq] at c1 c2
  have h := (Option.some.inj ha).trans (Option.some.inj hb).symm
  simp only [Reads.mk.injEq, true_and] at h
  exact ⟨c1.1.1.1, c2.1.1.1, c1.1.1.2, c2.1.1.2, c1.1.2, c1.2, c2.2, h.1, (List.mergeSort_perm _ _).symm.trans (h.2.symm ▸ List.mergeSort_perm _ _)⟩
theorem Shared.swap {A B : Mesh} {z : Zone} {hole : Option Int} {pa pb : List P} {w d e : P} (s : Shared A B z hole pa pb w d e) : Shared B A z hole pb pa w e d :=
  ⟨s.closedB, s.closedA, s.longB, s.longA, s.holds, s.fairB, s.fairA, s.winds.symm, s.near.symm⟩
theorem Shared.near_sum {A B : Mesh} {z : Zone} {hole : Option Int} {pa pb : List P} {w d e : P} (s : Shared A B z hole pa pb w d e)
    (g : Trio → Int) (h : ∀ t : Trio, g t.turn = g t) : sumOf g (A.near z hole pa) = sumOf g (B.near z hole pb) := by
  have := sumOf_perm g s.near
  rwa [sum_map, sum_map, sum_same (first_same g h), sum_same (first_same g h)] at this
theorem Shared.rest {A B : Mesh} {z : Zone} {hole : Option Int} {pa pb : List P} {w d e : P} (s : Shared A B z hole pa pb w d e) :
    Rest K A B (leftOver A B z hole pa pb) where
  closed := knit_closed _ fun e => by
    rw [sumOf_append, sum_map, sum_same (tilt_back e), sum_neg]
    have a := closed_evened A s.closedA e; have b := closed_evened B s.closedB e
    rw [near_far_sum A z hole pa s.longA] at a; rw [near_far_sum B z hole pb s.longB] at b
    have := s.near_sum (tilt e) (tilt_turned e); omega
  winds d p := by
    rw [winds_trios, winds_trios, winds_trios, leftOver, knit_tris, sumOf_append, sum_map, sum_same (crosses_back d p), sum_neg,
      near_far_sum A z hole pa s.longA, near_far_sum B z hole pb s.longB]
    have := s.near_sum (crossesT d p) (crosses_turned d p); omega
  fair d p fa fb := by
    rw [fair_trios, leftOver, knit_tris]
    intro t ht
    rcases List.mem_append.1 ht with h | h
    · exact (fair_trios A d p).1 fa t ((near_far_mem A z hole pa s.longA t).2 (.inr h))
    · obtain ⟨t', k, e⟩ := List.mem_map.1 h
      subst e; exact fair_back d p t' ((fair_trios B d p).1 fb t' ((near_far_mem B z hole pb s.longB t').2 (.inr k)))
/-- A place that no triangle holds that is kept out of the region. -/
def Zone.bare (z : Zone) (hole : Option Int) (p : V K) : Prop := ∀ n t, z.out hole n t = true → ¬ onT p t
theorem Shared.free {A B : Mesh} {z : Zone} {hole : Option Int} {pa pb : List P} {w d e : P} (_s : Shared A B z hole pa pb w d e)
    (p : V K) (b : z.bare hole p) : ¬ (leftOver A B z hole pa pb).skin p := by
  rw [skin_trios, leftOver, knit_tris]
  intro ⟨t, ht, on⟩
  rcases List.mem_append.1 ht with h | h
  · obtain ⟨n, hn⟩ := far_out A z hole pa t h; exact b n t hn on
  · obtain ⟨t', k, e⟩ := List.mem_map.1 h
    subst e; obtain ⟨n, hn⟩ := far_out B z hole pb t' k; exact b n t' hn (on_back p t' on)
theorem Shared.skin_to {A B : Mesh} {z : Zone} {hole : Option Int} {pa pb : List P} {w d e : P} (s : Shared A B z hole pa pb w d e)
    (p : V K) (b : z.bare hole p) (h : A.skin p) : B.skin p := by
  obtain ⟨t, ht, on⟩ := (skin_trios A p).1 h
  rcases (near_far_mem A z hole pa s.longA t).1 ht with h | h
  · have k := s.near.mem_iff.1 (List.mem_map_of_mem (f := Trio.first) h)
    obtain ⟨t', ht', e⟩ := List.mem_map.1 k
    refine (skin_trios B p).2 ⟨t', (near_far_mem B z hole pb s.longB t').2 (.inl ht'), ?_⟩
    have f : ∀ t : Trio, onT p t.first = onT p t := first_same (onT p) fun t => propext (on_turned p t)
    rw [← f t', e, f t]; exact on
  · obtain ⟨n, hn⟩ := far_out A z hole pa t h; exact absurd on (b n t hn)
/-- In a region without dents. -/
theorem Shared.solid_to {A B : Mesh} {z : Zone} {hole : Option Int} {pa pb : List P} {w d e : P} (s : Shared A B z hole pa pb w d e)
    (R : V K → Prop) (o : Open R) (b : ∀ p, R p → z.bare hole p) (a : Agree (leftOver A B z hole pa pb) R) (x : V K) (hx : R x) (h : A.solid x) : B.solid x :=
  agree_solid A B _ s.closedA s.rest R o (fun p hp => s.free p (b p hp)) (fun p hp => ⟨s.skin_to p (b p hp), s.swap.skin_to p (b p hp)⟩) a
    w.v e.v (fair_at B e w s.fairB) x hx h
theorem Shared.start {A B : Mesh} {z : Zone} {hole : Option Int} {pa pb : List P} {w d e : P} (s : Shared A B z hole pa pb w d e)
    (R : V K → Prop) (hw : R w.v) : Agree (leftOver A B z hole pa pb) R :=
  agree_start A B _ s.closedA s.closedB s.rest R w.v d.v e.v hw (fair_at A d w s.fairA) (fair_at B e w s.fairB) (by rw [winds_at, winds_at]; exact s.winds)

theorem bare_zone (z : Zone) (p : V K) (hp : z.inside p) : z.bare none p :=
  fun n t h => parted_sound z n t.1 t.2.1 t.2.2 h p hp
/-- **Two meshes that read the same hold the same points of a box, a rod or a ball**, whatever they are elsewhere. -/
theorem reads_sound (A B : Mesh) (z : Zone) (pa pb : List P) (w d e : P) (r : Reads)
    (ha : A.reads z none pa w d = some r) (hb : B.reads z none pb w e = some r) (x : V K) (hx : z.inside x) : A.solid x ↔ B.solid x := by
  have s := reads_shared A B z none pa pb w d e r ha hb
  have t := reads_shared B A z none pb pa w e d r hb ha
  exact ⟨s.solid_to z.inside z.open (bare_zone z) (s.start z.inside (holds_sound z w s.holds)) x hx,
    t.solid_to z.inside z.open (bare_zone z) (t.start z.inside (holds_sound z w t.holds)) x hx⟩

/-! ## The wall round a hole -/
/-- A direction across the axis. -/
def Axis.flat (t : Axis) (a b : K) : V K := match t with | x => ⟨0, a, b⟩ | y => ⟨b, 0, a⟩ | z => ⟨a, b, 0⟩
theorem Axis.flat_a (t : Axis) (a b : K) : t.a (t.flat a b) = a := by cases t <;> rfl
theorem Axis.flat_b (t : Axis) (a b : K) : t.b (t.flat a b) = b := by cases t <;> rfl
/-- The part of the wall on one side of a plane that keeps out of the hole. It has no dent. -/
def Zone.beside (z : Zone) (h : Int) (v : V K) (s : K) (p : V K) : Prop := z.inside p ∧ (h : K) * s < mix3 z.round v (p.plus (-1) z.lo.v)
theorem beside_is_open (z : Zone) (h : Int) (v : V K) (s : K) : Open (z.beside h v s) :=
  (z.open.both (open_half (onlyRound z.round v) (dotV (onlyRound z.round v) z.lo.v + h * s))).same fun p => by
    unfold Zone.beside; rw [only_dot z.round v p z.lo.v]
    exact and_congr_right fun _ => ⟨fun h => by grind, fun h => by grind⟩
/-- No triangle that is in the hole, or parted from the rod, comes there. -/
theorem beside_bare (z : Zone) (h : Int) (hh : 0 ≤ h) (v : V K) (s : K) (s0 : 0 ≤ s) (ss : s * s = sq3 z.round v) (p : V K) (hp : z.beside h v s p) :
    z.bare (some h) p := by
  intro b t o on
  have h' := cast_le (K := K) hh; rw [cast_zero] at h'
  simp only [Zone.out, Zone.missed, Bool.or_eq_true, Bool.and_eq_true, decide_eq_true_eq] at o
  rcases o with o | ⟨⟨x1, x2⟩, x3⟩
  · exact parted_sound z b t.1 t.2.1 t.2.2 o p hp.1 on
  let n := onlyRound z.round v
  have at_ : ∀ q : V K, dotV n q = dotV n (z.lo.v : V K) + mix3 z.round v (q.plus (-1) z.lo.v) := fun q => only_dot _ _ _ _
  have neg : ∀ q : V K, dotV ((⟨0, 0, 0⟩ : V K).plus (-1) n) q = - dotV n q := by intro q; simp only [dotV, V.plus]; grind
  have low : ∀ a : P, sq3P z.round (a.sub z.lo) ≤ h*h → dotV n (a.v : V K) ≤ dotV n (z.lo.v : V K) + h * s := by
    intro a ha
    have ha := cast_le (K := K) ha
    rw [← sq3_v, ← sub_v, cast_mul] at ha
    have cs := mix3_le z.round v ((a.v : V K).plus (-1) z.lo.v)
    rw [at_ a.v]
    rw [← ss] at cs
    generalize mix3 z.round v ((a.v : V K).plus (-1) z.lo.v) = u at *
    generalize sq3 z.round ((a.v : V K).plus (-1) z.lo.v) = w at *
    have m1 := OrderedRing.mul_nonneg (square_nonneg s) (show 0 ≤ (h : K) * h - w by grind)
    have : u ≤ h * s := le_of_sq_le (OrderedRing.mul_nonneg h' s0) (by grind)
    grind
  have hq := hp.2
  have hq2 : dotV n (z.lo.v : V K) + h * s < dotV n p := by rw [at_ p]; grind
  refine face_side ((⟨0, 0, 0⟩ : V K).plus (-1) n) _ _ _ p ?_ ?_ ?_ on
  · rw [neg, neg]; have := low _ x1; grind
  · rw [neg, neg]; have := low _ x2; grind
  · rw [neg, neg]; have := low _ x3; grind
/-- Two neighbours on the ring lie beside the same plane. -/
theorem step_beside (z : Zone) (t : Axis) (ht : z.round = t.round) (h : Int) (hh : 0 ≤ h) (p q : P) (hp : z.holds p = true) (hq : z.holds q = true)
    (s : stepOk h (z.across t p) (z.across t q) = true) :
    ∃ (v : V K) (l : K), 0 ≤ l ∧ l * l = sq3 z.round v ∧ z.beside h v l p.v ∧ z.beside h v l q.v := by
  simp only [stepOk, Zone.across, Bool.and_eq_true] at s
  have s1 := cast_lt (K := K) (of_decide_eq_true s.1); have s2 := cast_lt (K := K) (of_decide_eq_true s.2)
  have h' := cast_le (K := K) hh
  simp only [cast_mul, cast_sub, cast_add, cast_zero] at s1 s2 h'
  have ep : ∀ (v : V K) (p : P), mix3 z.round v ((p.v : V K).plus (-1) z.lo.v) = t.a v * (t.aP (p.sub z.lo) : K) + t.b v * (t.bP (p.sub z.lo) : K) := by
    intro v p; rw [ht, Axis.mix, sub_v, Axis.a_v, Axis.b_v]
  have main : ∃ (v : V K) (l : K), 0 ≤ l ∧ l * l = sq3 z.round v ∧ (h : K) * l < mix3 z.round v ((p.v : V K).plus (-1) z.lo.v) ∧
      (h : K) * l < mix3 z.round v ((q.v : V K).plus (-1) z.lo.v) := by
    simp only [ep]
    generalize (t.aP (p.sub z.lo) : K) = p1 at *; generalize (t.bP (p.sub z.lo) : K) = p2 at *
    generalize (t.aP (q.sub z.lo) : K) = q1 at *; generalize (t.bP (q.sub z.lo) : K) = q2 at *
    generalize (h : K) = k at *
    have l0 := Number.sqrt_nonneg (sq3 z.round (t.flat (q2 - p2) (p1 - q1)))
    have l1 := Number.sqrt_sq (sq3 z.round (t.flat (q2 - p2) (p1 - q1))) (sq3_nonneg _ _)
    refine ⟨t.flat (q2 - p2) (p1 - q1), _, l0, l1, ?_⟩
    have e : sq3 z.round (t.flat (q2 - p2) (p1 - q1)) = (q2 - p2) * (q2 - p2) + (p1 - q1) * (p1 - q1) := by
      rw [ht, Axis.sq, Axis.flat_a, Axis.flat_b]
    rw [Axis.flat_a, Axis.flat_b]
    generalize Number.sqrt (sq3 z.round (t.flat (q2 - p2) (p1 - q1))) = l at *
    rw [e] at l1
    have low : k * l < p1 * q2 - p2 * q1 := by
      refine Classical.byContradiction fun c => ?_
      have := sq_le (show 0 ≤ p1 * q2 - p2 * q1 by grind) (show p1 * q2 - p2 * q1 ≤ k * l by grind)
      have : k * l * (k * l) = k * k * ((q2 - p2) * (q2 - p2) + (p1 - q1) * (p1 - q1)) := by rw [← l1]; grind
      grind
    exact ⟨by grind, by grind⟩
  obtain ⟨v, l, a, b, c, d⟩ := main
  exact ⟨v, l, a, b, ⟨holds_sound z p hp, c⟩, ⟨holds_sound z q hq, d⟩⟩
/-- What goes from each point of a list to the next, goes to all. -/
theorem steps_on (z : Zone) (t : Axis) (h : Int) (Good : P → Prop)
    (step : ∀ p q, z.holds p = true → z.holds q = true → stepOk h (z.across t p) (z.across t q) = true → Good p → Good q)
    (l : List P) : ∀ g, Good g → ((g :: l).all z.holds) = true → stepsOk h (z.across t g) (l.map (z.across t)) = true → ∀ p ∈ g :: l, Good p := by
  induction l with
  | nil => intro g hg _ _ p hp; rcases List.mem_cons.1 hp with rfl | hp; exact hg; exact absurd hp List.not_mem_nil
  | cons k l ih =>
    intro g hg all ok p hp
    simp only [List.all_cons, Bool.and_eq_true] at all
    simp only [List.map_cons, stepsOk, Bool.and_eq_true] at ok
    rcases List.mem_cons.1 hp with rfl | hp
    · exact hg
    · exact ih k (step g k all.1 all.2.1 ok.1 hg) (by simp only [List.all_cons, Bool.and_eq_true]; exact all.2) ok.2 p hp
/-- The points of the ring go round the hole, close enough together, and are in the rod. Its first half ends where the second begins. -/
def Zone.ring (z : Zone) (t : Axis) (h : Int) (g : P) (l : List P) (k : P) (r : List P) : Bool :=
  z.round == t.round && decide (0 ≤ h) && ringOk h (z.across t g) (l.map (z.across t)) (z.across t k) (r.map (z.across t))
  && (g :: l).all z.holds && (k :: r).all z.holds && l.contains k
/-- From one point of the ring the two agree in every plain part of the wall. -/
theorem Shared.wall_to {A B : Mesh} {z : Zone} {h : Int} {pa pb : List P} {g d e : P} (s : Shared A B z (some h) pa pb g d e)
    (t : Axis) (l : List P) (k : P) (r : List P) (ring : z.ring t h g l k r = true) (x : V K) (hx : z.inside x) (far : (h : K) * h < z.off x)
    (sx : A.solid x) : B.solid x := by
  simp only [Zone.ring, Bool.and_eq_true, beq_iff_eq, decide_eq_true_eq] at ring
  obtain ⟨⟨⟨⟨⟨h2, h3⟩, h6⟩, a1⟩, a2⟩, hk⟩ := ring
  have hk : k ∈ l := by simpa using hk
  have steps := h6; simp only [ringOk, Bool.and_eq_true] at steps
  let D := leftOver A B z (some h) pa pb
  let Good : P → Prop := fun p => ∃ R : V K → Prop, Open R ∧ (∀ q, R q → z.bare (some h) q) ∧ R p.v ∧ Agree D R
  have clean : ∀ R : V K → Prop, (∀ q, R q → z.bare (some h) q) → ∀ q, R q → ¬ D.skin q := fun R b q hq => s.free q (b q hq)
  have step : ∀ p q, z.holds p = true → z.holds q = true → stepOk h (z.across t p) (z.across t q) = true → Good p → Good q := by
    intro p q hp hq ok ⟨R, o, b, hR, a⟩
    obtain ⟨v, m, m0, mm, bp, bq⟩ := step_beside (K := K) z t h2 h h3 p q hp hq ok
    exact ⟨z.beside h v m, beside_is_open z h v m, beside_bare z h h3 v m m0 mm, bq,
      agree_on D (s.rest (K := K)).closed R _ o (beside_is_open z h v m) (clean R b) a p.v hR bp⟩
  -- The first point has a next one, and lies beside the same plane.
  have first : Good g := by
    cases l with
    | nil => exact absurd hk List.not_mem_nil
    | cons q l =>
      have a1 := a1; simp only [List.all_cons, Bool.and_eq_true] at a1
      have ok := steps.1.2; simp only [List.map_cons, stepsOk, Bool.and_eq_true] at ok
      obtain ⟨v, m, m0, mm, bp, _⟩ := step_beside (K := K) z t h2 h h3 g q a1.1 a1.2.1 ok.1
      exact ⟨z.beside h v m, beside_is_open z h v m, beside_bare z h h3 v m m0 mm, bp, s.start _ bp⟩
  have one := steps_on z t h Good step l g first a1 steps.1.2
  have two := steps_on z t h Good step r k (one k (List.mem_cons_of_mem _ hk)) a2 steps.2
  have all : ∀ p ∈ (g :: l) ++ (k :: r), Good p := fun p hp => (List.mem_append.1 hp).elim (one p) (two p)
  -- The point sees one of them.
  rw [Zone.off_eq] at far
  have h3' := cast_le (K := K) h3; rw [cast_zero] at h3'
  have hs := h2 ▸ Axis.sq t (x.plus (-1) z.lo.v)
  have q1 := Number.sqrt_nonneg (sq3 z.round (x.plus (-1) z.lo.v))
  have q2 := Number.sqrt_sq (sq3 z.round (x.plus (-1) z.lo.v)) (sq3_nonneg _ _)
  generalize Number.sqrt (sq3 z.round (x.plus (-1) z.lo.v)) = m at *
  have up : (h : K) < m := by
    refine Classical.byContradiction fun c => ?_
    have := sq_le q1 (show m ≤ (h : K) by grind); grind
  obtain ⟨c, hc, see⟩ := ring_sees h h3 _ _ _ _ h6 (t.a (x.plus (-1) z.lo.v)) (t.b (x.plus (-1) z.lo.v)) m q1 (by rw [q2]; exact hs) (by grind)
  rw [show z.across t g :: l.map (z.across t) ++ z.across t k :: r.map (z.across t) = ((g :: l) ++ (k :: r)).map (z.across t) by simp] at hc
  obtain ⟨w, hw, ew⟩ := List.mem_map.1 hc
  have inw : z.holds w = true := (List.mem_append.1 hw).elim (List.all_eq_true.1 a1 w) (List.all_eq_true.1 a2 w)
  obtain ⟨R, o, b, hR, a⟩ := all w hw
  have bw : z.beside h (x.plus (-1) z.lo.v) m (w.v : V K) := ⟨holds_sound z w inw, by
    rw [h2, Axis.mix, sub_v w z.lo, Axis.a_v, Axis.b_v]; subst ew; simp only [Zone.across] at see; exact see⟩
  have bx : z.beside h (x.plus (-1) z.lo.v) m x := ⟨hx, by
    rw [mix3_self, ← q2]; have := OrderedRing.mul_pos (show 0 < m by grind) (show 0 < m - (h : K) by grind); grind⟩
  have oS := beside_is_open z h (x.plus (-1) z.lo.v) m
  have go : Agree D (z.beside h (x.plus (-1) z.lo.v) m) := agree_on D (s.rest (K := K)).closed R _ o oS (clean R b) a w.v hR bw
  exact s.solid_to (z.beside h (x.plus (-1) z.lo.v) m) oS (beside_bare z h h3 _ m q1 q2) go x bx sx
/-- **Two meshes that read the same hold the same points of a wall round a hole**, whatever they are elsewhere, in the hole too. -/
theorem reads_wall (A B : Mesh) (z : Zone) (t : Axis) (h : Int) (l : List P) (k : P) (s : List P) (pa pb : List P) (g d e : P) (r : Reads)
    (ring : z.ring t h g l k s = true) (ha : A.reads z (some h) pa g d = some r) (hb : B.reads z (some h) pb g e = some r)
    (x : V K) (hx : z.inside x) (far : (h : K) * h < z.off x) : A.solid x ↔ B.solid x :=
  ⟨(reads_shared A B z _ pa pb g d e r ha hb).wall_to t l k s ring x hx far, (reads_shared B A z _ pb pa g e d r hb ha).wall_to t l k s ring x hx far⟩

/-! ## What that means for a claim -/
/-- **A change that alters a claim's region is seen**: when a point of it is material before and not after, or the other way
round, what is read differs. -/
theorem change_seen (A B : Mesh) (z : Zone) (pa pb : List P) (w d e : P) (x : V K) (hx : z.inside x) (n : ¬ (A.solid x ↔ B.solid x))
    (r : Reads) (ha : A.reads z none pa w d = some r) : B.reads z none pb w e ≠ some r :=
  fun hb => n (reads_sound A B z pa pb w d e r ha hb x hx)
/-- What was proved free stays free, without another look. -/
theorem free_stays (A B : Mesh) (z : Zone) (pa pb q : List P) (w d e v c : P) (r : Reads) (ha : A.reads z none pa w d = some r)
    (hb : B.reads z none pb w e = some r) (h : A.freeAt z q v c = true) (x : V K) (hx : z.inside x) : ¬ B.solid x :=
  fun k => free_sound A z q v c h x hx ((reads_sound A B z pa pb w d e r ha hb x hx).2 k)
/-- And what was proved full stays full. -/
theorem full_stays (A B : Mesh) (z : Zone) (pa pb q : List P) (w d e v c : P) (r : Reads) (ha : A.reads z none pa w d = some r)
    (hb : B.reads z none pb w e = some r) (h : A.fullAt z q v c = true) (x : V K) (hx : z.inside x) : B.solid x :=
  (reads_sound A B z pa pb w d e r ha hb x hx).1 (full_sound A z q v c h x hx)

/-! ## None outside a region -/
/-- The triangles with a corner outside. That there is none outside reads these alone: what is altered within does not matter. -/
def Mesh.outside (m : Mesh) (z : Zone) : List Trio :=
  ((m.trios.filter fun t => !(z.has t.1 && z.has t.2.1 && z.has t.2.2)).map Trio.first).mergeSort Trio.le
theorem within_outside (m : Mesh) (z : Zone) (h : m.closed = true) : m.withinAt z = true ↔ m.outside z = [] := by
  have e : m.outside z = [] ↔ m.trios.filter (fun t => !(z.has t.1 && z.has t.2.1 && z.has t.2.2)) = [] := by
    unfold Mesh.outside
    exact ⟨fun k => List.map_eq_nil_iff.1 (List.nil_perm.1 (k ▸ List.mergeSort_perm _ _)), fun k => by rw [k]; simp⟩
  rw [e, List.filter_eq_nil_iff]
  simp only [Mesh.withinAt, h, Bool.true_and, List.all_eq_true, Mesh.trios, List.mem_map, Bool.not_eq_true', Bool.not_eq_false]
  exact ⟨fun k t ⟨f, hf, e⟩ => by rw [← e]; exact k f hf, fun k f hf => k (m.trio f) ⟨f, hf, rfl⟩⟩
/-- **Two meshes with the same triangles outside are both within the region, or neither is.** -/
theorem outside_same (A B : Mesh) (z : Zone) (ha : A.closed = true) (hb : B.closed = true) (h : A.outside z = B.outside z) : A.withinAt z = B.withinAt z := by
  rw [Bool.eq_iff_iff, within_outside A z ha, within_outside B z hb, h]

/-! ## Cases -/
private def cube (l h : Int) : Mesh :=
  ⟨#[⟨l, l, l⟩, ⟨h, l, l⟩, ⟨l, h, l⟩, ⟨h, h, l⟩, ⟨l, l, h⟩, ⟨h, l, h⟩, ⟨l, h, h⟩, ⟨h, h, h⟩],
    [(0, 2, 1), (1, 2, 3), (4, 5, 6), (5, 7, 6), (0, 1, 4), (1, 5, 4), (2, 6, 3), (3, 6, 7), (0, 4, 2), (2, 4, 6), (1, 3, 5), (3, 7, 5)]⟩
private def beside (a b : Mesh) : Mesh :=
  ⟨a.corners ++ b.corners, a.faces ++ b.faces.map fun f => (f.1 + a.corners.size, f.2.1 + a.corners.size, f.2.2 + a.corners.size)⟩
private def room : Zone := ⟨(false, false, false), ⟨5, -2, -2⟩, ⟨15, 2, 2⟩, 0⟩
/-- For each side of a cube the plane along it. The side at `h` of the small one is in the room. -/
private def sides : List P := [⟨0, 0, -1⟩, ⟨0, 0, -1⟩, ⟨0, 0, 1⟩, ⟨0, 0, 1⟩, ⟨0, -1, 0⟩, ⟨0, -1, 0⟩, ⟨0, 1, 0⟩, ⟨0, 1, 0⟩, ⟨-1, 0, 0⟩, ⟨-1, 0, 0⟩, ⟨1, 0, 0⟩, ⟨1, 0, 0⟩]
/-- **Why the count is read and not only whether the point is inside.** A cube, and the same cube in a larger one: the same
triangles reach the room, the point is inside of both, and yet there is air in the room of the one and none in that of the other. -/
theorem inside_is_not_enough : let A := cube (-10) 10; let B := beside A (cube (-90) 90); let w : P := ⟨7, 0, 1⟩; let d : P := ⟨1009, 203, 398⟩
    A.near room none sides = B.near room none (sides ++ sides) ∧ (A.near room none sides).length = 2 ∧ 0 < A.windsAt d w ∧ 0 < B.windsAt d w ∧
    room.holds ⟨13, 0, 1⟩ = true ∧ A.freeAt ⟨(false, false, false), ⟨12, -1, 0⟩, ⟨14, 1, 2⟩, 0⟩ (List.replicate 12 ⟨-1, 0, 0⟩) ⟨13, 0, 1⟩ d = true ∧
    B.fairAt d ⟨13, 0, 1⟩ = true ∧ 0 < B.windsAt d ⟨13, 0, 1⟩ ∧ A.reads room none sides w d ≠ none ∧ B.reads room none (sides ++ sides) w d ≠ none := by
  decide
end Geo
#print axioms Geo.sum_map
#print axioms Geo.sum_neg
#print axioms Geo.sum_same
#print axioms Geo.winds_trios
#print axioms Geo.fair_trios
#print axioms Geo.skin_trios
#print axioms Geo.crosses_turned
#print axioms Geo.crosses_back
#print axioms Geo.on_turned
#print axioms Geo.on_back
#print axioms Geo.fair_back
#print axioms Geo.tilt_turned
#print axioms Geo.lap_beq
#print axioms Geo.tilt_back
#print axioms Geo.count_sides
#print axioms Geo.tilt_sum
#print axioms Geo.count_lap
#print axioms Geo.closed_evened
#print axioms Geo.in_corners
#print axioms Geo.knit_corner
#print axioms Geo.knit_tris
#print axioms Geo.knit_closed
#print axioms Geo.fairT_off
#print axioms Geo.fair_no_skin
#print axioms Geo.passes_none
#print axioms Geo.fair_both
#print axioms Geo.agree_start
#print axioms Geo.agree_on
#print axioms Geo.agree_solid
#print axioms Geo.first_same
#print axioms Geo.near_far_sum
#print axioms Geo.near_far_mem
#print axioms Geo.far_out
#print axioms Geo.reads_shared
#print axioms Geo.Shared.swap
#print axioms Geo.Shared.near_sum
#print axioms Geo.Shared.rest
#print axioms Geo.Shared.free
#print axioms Geo.Shared.skin_to
#print axioms Geo.Shared.solid_to
#print axioms Geo.Shared.start
#print axioms Geo.bare_zone
#print axioms Geo.reads_sound
#print axioms Geo.Axis.flat_a
#print axioms Geo.Axis.flat_b
#print axioms Geo.beside_is_open
#print axioms Geo.beside_bare
#print axioms Geo.step_beside
#print axioms Geo.steps_on
#print axioms Geo.Shared.wall_to
#print axioms Geo.reads_wall
#print axioms Geo.change_seen
#print axioms Geo.free_stays
#print axioms Geo.full_stays
#print axioms Geo.within_outside
#print axioms Geo.outside_same
#print axioms Geo.inside_is_not_enough
