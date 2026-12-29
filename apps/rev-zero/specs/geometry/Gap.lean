import Meet
import Wall
/-! The gap between two parts, exact on their triangles. Planes keep the triangles of the one part away from those of the
other, many at once where they lie far apart and pair by pair where they lie close. Then one ray from each connected piece
tells that it is not inside the other part. Core Lean only. -/
namespace Geo
open Lean Grind
attribute [local instance] Ring.intCast Semiring.natCast
variable {K : Type} [Number K]
abbrev Face := Nat × Nat × Nat

/-! ## All that is near a triangle -/
/-- Nearer than `d` to a point of the set. -/
def nearTo (C : V K → Prop) (d : K) (p : V K) : Prop := ∃ c, C c ∧ dist p c < d * d
theorem beside_open (C : V K → Prop) (d : K) (h : ∀ c u : V K, C c → C (c.plus 1 u) → ∀ s : K, 0 ≤ s → s ≤ 1 → C (c.plus s u)) : Open (nearTo C d) where
  joined p u a b s h1 h2 := by
    obtain ⟨c, ic, dc⟩ := a; obtain ⟨e, ie, de⟩ := b
    have he : e = c.plus 1 (e.plus (-1) c) := by cases e; simp only [V.plus]; congr 1 <;> grind
    refine ⟨c.plus s (e.plus (-1) c), h c _ ic (by rw [← he]; exact ie) s h1 h2, ?_⟩
    -- Seen from the point of the set that goes along with it, it moves on a line between two points of a ball.
    let q : V K := p.plus (-1) c
    let w : V K := u.plus (-1) (e.plus (-1) c)
    have o := (open_round (true, true, true) (⟨0, 0, 0⟩ : V K) (d * d)).joined q w
      (by have : sq3 (true, true, true) (q.plus (-1) ⟨0, 0, 0⟩) = dist p c := by simp only [q, dist, sq3, V.plus, ite_true]; grind
          show sq3 _ _ < _; rw [this]; exact dc)
      (by have : sq3 (true, true, true) ((q.plus 1 w).plus (-1) ⟨0, 0, 0⟩) = dist (p.plus 1 u) e := by simp only [q, w, dist, sq3, V.plus, ite_true]; grind
          show sq3 _ _ < _; rw [this]; exact de) s h1 h2
    have g : dist (p.plus s u) (c.plus s (e.plus (-1) c)) = sq3 (true, true, true) ((q.plus s w).plus (-1) ⟨0, 0, 0⟩) := by
      simp only [q, w, dist, sq3, V.plus, ite_true]; grind
    rw [g]; exact o
  round p u a := by
    obtain ⟨c, ic, dc⟩ := a
    obtain ⟨m, hm, f⟩ := (open_round (true, true, true) c (d * d)).round p u (by show sq3 _ _ < _; rw [← dist_sq]; exact dc)
    exact ⟨m, hm, fun e h1 h2 => ⟨c, ic, by rw [dist_sq]; exact f e h1 h2⟩⟩
/-- The points of one triangle of a mesh. -/
def Mesh.on (m : Mesh) (f : Face) (p : V K) : Prop :=
  onFace ((m.corner f.1).from ⟨0, 0, 0⟩) ((m.corner f.2.1).from ⟨0, 0, 0⟩) ((m.corner f.2.2).from ⟨0, 0, 0⟩) p
theorem on_joined (m : Mesh) (f : Face) (c u : V K) (a : m.on f c) (b : m.on f (c.plus 1 u)) (s : K) (h1 : 0 ≤ s) (h2 : s ≤ 1) : m.on f (c.plus s u) := by
  obtain ⟨x, y, z, x0, y0, z0, one, e⟩ := a; obtain ⟨x', y', z', x1, y1, z1, one', e'⟩ := b
  have mix : ∀ p q : K, 0 ≤ p → 0 ≤ q → 0 ≤ p + s * (q - p) := by
    intro p q hp hq
    have := OrderedRing.mul_nonneg h1 hq; have := OrderedRing.mul_nonneg (show 0 ≤ 1 - s by grind) hp; grind
  refine ⟨_, _, _, mix x x' x0 x1, mix y y' y0 y1, mix z z' z0 z1, by grind, ?_⟩
  obtain ⟨cx, cy, cz⟩ := c
  simp only [V.plus, V.mk.injEq] at e e' ⊢
  refine ⟨?_, ?_, ?_⟩ <;> grind
theorem on_corners (m : Mesh) (f : Face) (i : Nat) (h : i = f.1 ∨ i = f.2.1 ∨ i = f.2.2) : m.on f ((m.corner i).v : V K) := by
  have o := OrderedRing.zero_lt_one (R := K)
  rcases h with rfl | rfl | rfl
  · exact ⟨1, 0, 0, by grind, by grind, by grind, by grind, by simp only [P.v, P.from]; congr 1 <;> grind⟩
  · exact ⟨0, 1, 0, by grind, by grind, by grind, by grind, by simp only [P.v, P.from]; congr 1 <;> grind⟩
  · exact ⟨0, 0, 1, by grind, by grind, by grind, by grind, by simp only [P.v, P.from]; congr 1 <;> grind⟩

/-! ## Planes between the triangles -/
/-- How the pairs of triangles are told apart. `apart`: seen along `n`, the first ones end at `k` and the second ones begin
`m` further. Otherwise one of the two lists is cut in two. -/
inductive Pairs
  | apart (n : P) (k m : Int)
  | first (i : Nat) (a b : Pairs)
  | second (i : Nat) (a b : Pairs)
deriving Repr, Inhabited
def Mesh.upTo (m : Mesh) (n : P) (k : Int) (f : Face) : Bool :=
  decide (n.dot (m.corner f.1) ≤ k) && decide (n.dot (m.corner f.2.1) ≤ k) && decide (n.dot (m.corner f.2.2) ≤ k)
def Mesh.from (m : Mesh) (n : P) (k : Int) (f : Face) : Bool :=
  decide (k ≤ n.dot (m.corner f.1)) && decide (k ≤ n.dot (m.corner f.2.1)) && decide (k ≤ n.dot (m.corner f.2.2))
def Pairs.hold (A B : Mesh) (d : Int) : Pairs → List Face → List Face → Bool
  | apart n k m, r, s => decide (0 < m) && decide (d*d * n.dot n ≤ m*m) && r.all (A.upTo n k) && s.all (B.from n (k + m))
  | first i a b, r, s => a.hold A B d (r.take i) s && b.hold A B d (r.drop i) s
  | second i a b, r, s => a.hold A B d r (s.take i) && b.hold A B d r (s.drop i)
theorem up_to (m : Mesh) (n : P) (k : Int) (f : Face) (g : m.upTo n k f = true) (p : V K) (h : m.on f p) : dotV n.v p ≤ (k : K) := by
  simp only [Mesh.upTo, Bool.and_eq_true, decide_eq_true_eq] at g
  have k1 := cast_le (K := K) g.1.1; have k2 := cast_le (K := K) g.1.2; have k3 := cast_le (K := K) g.2
  rw [← dot_v] at k1 k2 k3
  -- Seen the other way along `n`, they lie beyond `-k`.
  have back : ∀ q : V K, dotV ⟨-(n.v : V K).x, -(n.v : V K).y, -(n.v : V K).z⟩ q = - dotV n.v q := by intro q; simp only [dotV]; grind
  have := face_beyond ⟨-(n.v : V K).x, -(n.v : V K).y, -(n.v : V K).z⟩ (-(k : K)) _ _ _ p h
    (by rw [back]; grind) (by rw [back]; grind) (by rw [back]; grind)
  rw [back] at this; grind
theorem from_on (m : Mesh) (n : P) (k : Int) (f : Face) (g : m.from n k f = true) (p : V K) (h : m.on f p) : (k : K) ≤ dotV n.v p := by
  simp only [Mesh.from, Bool.and_eq_true, decide_eq_true_eq] at g
  have k1 := cast_le (K := K) g.1.1; have k2 := cast_le (K := K) g.1.2; have k3 := cast_le (K := K) g.2
  rw [← dot_v] at k1 k2 k3
  exact face_beyond n.v (k : K) _ _ _ p h k1 k2 k3
theorem pairs_sound (A B : Mesh) (d : Int) (c : Pairs) : ∀ r s : List Face, c.hold A B d r s = true →
    ∀ f ∈ r, ∀ g ∈ s, ∀ p q : V K, A.on f p → B.on g q → (d : K) * d ≤ dist p q := by
  induction c with
  | apart n k m =>
    intro r s h f hf g hg p q hp hq
    simp only [Pairs.hold, Bool.and_eq_true, decide_eq_true_eq] at h
    obtain ⟨⟨⟨h1, h2⟩, h3⟩, h4⟩ := h
    have a := up_to A n k f (List.all_eq_true.1 h3 f hf) p hp
    have b := from_on B n _ g (List.all_eq_true.1 h4 g hg) q hq
    have m0 := cast_lt (K := K) h1; have m2 := cast_le (K := K) h2
    rw [cast_zero] at m0; simp only [cast_mul] at m2; rw [← dot_v] at m2; rw [cast_add] at b
    have e : dotV n.v q = dotV n.v p + mix3 (true, true, true) n.v (q.plus (-1) p) := by simp only [dotV, mix3, V.plus, P.v, ite_true]; grind
    have cs := mix3_le (true, true, true) (n.v : V K) (q.plus (-1) p)
    rw [dist_comm, dist_sq]
    have s : dotV (n.v : V K) n.v = sq3 (true, true, true) n.v := by simp only [dotV, sq3, ite_true]
    rw [s] at m2
    have nn := sq3_nonneg (true, true, true) (n.v : V K)
    generalize mix3 (true, true, true) (n.v : V K) (q.plus (-1) p) = u at *
    generalize sq3 (true, true, true) (n.v : V K) = w at *; generalize sq3 (true, true, true) (q.plus (-1) p) = v at *
    have := sq_le (show (0 : K) ≤ m by grind) (show (m : K) ≤ u by grind)
    have := OrderedRing.mul_pos m0 m0
    refine Classical.byContradiction fun no => ?_
    by_cases z : w = 0
    · subst z; grind
    · have := OrderedRing.mul_pos (show 0 < w by grind) (show 0 < (d : K) * d - v by grind); grind
  | first i a b iha ihb =>
    intro r s h f hf
    simp only [Pairs.hold, Bool.and_eq_true] at h
    rw [← List.take_append_drop i r] at hf
    exact (List.mem_append.1 hf).elim (iha _ _ h.1 f) (ihb _ _ h.2 f)
  | second i a b iha ihb =>
    intro r s h f hf g hg
    simp only [Pairs.hold, Bool.and_eq_true] at h
    rw [← List.take_append_drop i s] at hg
    exact (List.mem_append.1 hg).elim (iha _ _ h.1 f hf g) (ihb _ _ h.2 f hf g)

/-! ## A walk over the skin -/
/-- `start`: from `w`, right beside the first corner of a triangle, a ray along `e` tells that it is outside the other part.
`go`: a triangle with a corner that is known makes its other corners known. -/
inductive Walk
  | start (f : Nat) (w e : P)
  | go (f : Nat)
deriving Repr, Inhabited
/-- The corners that are known to be outside the other part after a walk. -/
def walked (A B : Mesh) (d : Int) : List Walk → List Nat → Option (List Nat)
  | [], l => some l
  | .start f w e :: r, l =>
    match A.faces[f]? with
    | none => none
    | some t => let v := w.sub (A.corner t.1)
      if v.dot v < d*d && B.fairAt e w && decide (B.windsAt e w ≤ 0) then walked A B d r (t.1 :: l) else none
  | .go f :: r, l =>
    match A.faces[f]? with
    | none => none
    | some t => if l.contains t.1 || l.contains t.2.1 || l.contains t.2.2 then walked A B d r (t.1 :: t.2.1 :: t.2.2 :: l) else none
/-- Every triangle of `A` hangs together with a place outside `B`. -/
def allOut (A B : Mesh) (d : Int) (walk : List Walk) : Bool :=
  match walked A B d walk [] with
  | none => false
  | some l => A.faces.all fun f => l.contains f.1
def isOut (A B : Mesh) (K : Type) [Number K] (i : Nat) : Prop := ∃ n : Int, n ≤ 0 ∧ B.seen n ((A.corner i).v : V K)
theorem corner_beside (A : Mesh) (d : Int) (hd : 0 < d) (f : Face) (i : Nat) (h : i = f.1 ∨ i = f.2.1 ∨ i = f.2.2) : nearTo (A.on f) (d : K) ((A.corner i).v : V K) :=
  ⟨_, on_corners A f i h, by rw [dist_self]; have := cast_lt (K := K) (Int.mul_pos hd hd); rwa [cast_zero, cast_mul] at this⟩
theorem beside_free (A B : Mesh) (d : Int) (far : ∀ f ∈ A.faces, ∀ g ∈ B.faces, ∀ p q : V K, A.on f p → B.on g q → (d : K) * d ≤ dist p q)
    (f : Face) (hf : f ∈ A.faces) (p : V K) (hp : nearTo (A.on f) (d : K) p) : ¬ B.skin p := by
  intro ⟨g, hg, k⟩; obtain ⟨c, hc, n⟩ := hp
  have := far f hf g hg c p hc k; rw [dist_comm] at n; grind
theorem walked_sound (A B : Mesh) (hB : B.closed = true) (d : Int) (hd : 0 < d)
    (far : ∀ f ∈ A.faces, ∀ g ∈ B.faces, ∀ p q : V K, A.on f p → B.on g q → (d : K) * d ≤ dist p q) (w : List Walk) :
    ∀ l l' : List Nat, walked A B d w l = some l' → (∀ i ∈ l, isOut A B K i) → ∀ i ∈ l', isOut A B K i := by
  induction w with
  | nil => intro l l' h k; simp only [walked, Option.some.injEq] at h; subst h; exact k
  | cons a w ih =>
    intro l l' h k
    cases a with
    | start f w e =>
      simp only [walked] at h
      split at h
      · simp at h
      · rename_i t ht
        have mem := List.mem_of_getElem? ht
        split at h
        · rename_i g
          simp only [Bool.and_eq_true, decide_eq_true_eq] at g
          obtain ⟨⟨g1, g2⟩, g3⟩ := g
          refine ih _ _ h fun i hi => ?_
          rcases List.mem_cons.1 hi with rfl | hi
          · refine ⟨_, by rw [← winds_at (K := K)] at g3; exact g3, seen_all B hB (nearTo (A.on t) (d : K)) (beside_open _ _ (on_joined A t)) (beside_free A B d far t mem) w.v e.v ?_ (fair_at B e w g2) _
              (corner_beside A d hd t _ (.inl rfl))⟩
            refine ⟨_, on_corners A t _ (.inl rfl), ?_⟩
            have := cast_lt (K := K) g1
            simp only [P.dot, P.sub, cast_add, cast_mul, cast_sub] at this
            simp only [dist, P.v]; grind
          · exact k i hi
        · simp at h
    | go f =>
      simp only [walked] at h
      split at h
      · simp at h
      · rename_i t ht
        have mem := List.mem_of_getElem? ht
        split at h
        · rename_i g
          simp only [Bool.or_eq_true, List.contains_iff_mem] at g
          have go : ∀ i j, (i = t.1 ∨ i = t.2.1 ∨ i = t.2.2) → (j = t.1 ∨ j = t.2.1 ∨ j = t.2.2) → isOut A B K i → isOut A B K j := by
            intro i j hi hj ⟨n, hn, s⟩
            exact ⟨n, hn, seen_spreads B hB (nearTo (A.on t) (d : K)) (beside_open _ _ (on_joined A t)) (beside_free A B d far t mem)
              (corner_beside A d hd t i hi) (corner_beside A d hd t j hj) s⟩
          have all : ∀ j, (j = t.1 ∨ j = t.2.1 ∨ j = t.2.2) → isOut A B K j := by
            intro j hj
            rcases g with (g | g) | g
            · exact go _ j (.inl rfl) hj (k _ g)
            · exact go _ j (.inr (.inl rfl)) hj (k _ g)
            · exact go _ j (.inr (.inr rfl)) hj (k _ g)
          refine ih _ _ h fun i hi => ?_
          simp only [List.mem_cons] at hi
          rcases hi with q | q | q | q
          · exact all i (.inl q)
          · exact all i (.inr (.inl q))
          · exact all i (.inr (.inr q))
          · exact k i q
        · simp at h
theorem all_out (A B : Mesh) (hB : B.closed = true) (d : Int) (hd : 0 < d)
    (far : ∀ f ∈ A.faces, ∀ g ∈ B.faces, ∀ p q : V K, A.on f p → B.on g q → (d : K) * d ≤ dist p q) (w : List Walk)
    (h : allOut A B d w = true) : clearOf A B (d : K) := by
  intro p ⟨f, hf, k⟩ x near sx
  unfold allOut at h
  split at h
  · simp at h
  · rename_i l e
    have m := List.all_eq_true.1 h f hf
    rw [List.contains_iff_mem] at m
    obtain ⟨n, hn, s⟩ := walked_sound A B hB d hd far w [] l e (fun _ h => absurd h List.not_mem_nil) f.1 m
    have o := beside_open (A.on f) (d : K) (on_joined A f)
    have free := beside_free A B d far f hf
    have hx : nearTo (A.on f) (d : K) x := ⟨p, k, near⟩
    have hc := corner_beside (K := K) A d hd f f.1 (.inl rfl)
    obtain ⟨n', hn', s'⟩ := solid_seen B hB _ o free hx sx
    obtain ⟨q, c, hq, fq, e⟩ := s _ o hc
    have := seen_counts B hB _ o free hx hq s' fq
    omega
/-- Two closed meshes, planes between their triangles, and a walk over the skin of each. -/
def gapAt (A B : Mesh) (d : Int) (c : Pairs) (over under : List Walk) : Bool :=
  decide (0 < d) && A.closed && B.closed && c.hold A B d A.faces B.faces && allOut A B d over && allOut B A d under
/-- **What passes keeps its distance**: no point of the one part is nearer than `d` to a point of the other, and so neither is
in the other. -/
theorem gap_sound (A B : Mesh) (d : Int) (c : Pairs) (over under : List Walk) (g : gapAt A B d c over under = true) :
    Apart (d : K) (A.solid : V K → Prop) B.solid := by
  simp only [gapAt, Bool.and_eq_true, decide_eq_true_eq] at g
  obtain ⟨⟨⟨⟨⟨g1, g2⟩, g3⟩, g4⟩, g5⟩, g6⟩ := g
  have far := pairs_sound (K := K) A B d c _ _ g4
  have d0 := cast_lt (K := K) g1; rw [cast_zero] at d0
  exact parts_apart A B g2 g3 (d : K) d0 (all_out A B g3 d g1 far over g5)
    (all_out B A g2 d g1 (fun f hf g hg p q hp hq => by rw [dist_comm]; exact far g hg f hf q p hq hp) under g6)

/-! ## A gap that is too small -/
/-- A point of a triangle, as whole shares of its corners. -/
structure Spot where
  f : Nat
  s : Int
  t : Int
  u : Int
deriving Repr, Inhabited
def Spot.all (q : Spot) : Int := q.s + q.t + q.u
def Spot.times (q : Spot) (m : Mesh) : P :=
  let f := m.faces.getD q.f (0, 0, 0); let a := m.corner f.1; let b := m.corner f.2.1; let c := m.corner f.2.2
  ⟨q.s*a.x + q.t*b.x + q.u*c.x, q.s*a.y + q.t*b.y + q.u*c.y, q.s*a.z + q.t*b.z + q.u*c.z⟩
def Spot.sane (q : Spot) (m : Mesh) : Bool := decide (q.f < m.faces.length) && decide (0 ≤ q.s) && decide (0 ≤ q.t) && decide (0 ≤ q.u) && decide (0 < q.all)
/-- Both shares have the same whole, so that lengths can be compared without a quotient. -/
def tightAt (A B : Mesh) (d : Int) (p q : Spot) : Bool :=
  let v := (p.times A).sub (q.times B)
  p.sane A && q.sane B && p.all == q.all && decide (v.dot v < d*d * (p.all*p.all))
noncomputable def Spot.at (q : Spot) (m : Mesh) : V K := let v := q.times m; ⟨(v.x : K) / q.all, (v.y : K) / q.all, (v.z : K) / q.all⟩
theorem spot_solid (q : Spot) (m : Mesh) (h : q.sane m = true) : m.solid (q.at m : V K) := by
  simp only [Spot.sane, Bool.and_eq_true, decide_eq_true_eq] at h
  obtain ⟨⟨⟨⟨h1, h2⟩, h3⟩, h4⟩, h5⟩ := h
  have k2 := cast_le (K := K) h2; have k3 := cast_le (K := K) h3; have k4 := cast_le (K := K) h4; have k5 := cast_lt (K := K) h5
  rw [cast_zero] at k2 k3 k4 k5
  have inv : 0 < (q.all : K)⁻¹ := (Field.IsOrdered.inv_pos_iff).2 k5
  have one : (q.all : K) * (q.all : K)⁻¹ = 1 := Field.mul_inv_cancel (by grind)
  have sum : (q.all : K) = q.s + q.t + q.u := by simp only [Spot.all, cast_add]
  refine counted_solid m _ (.inl ⟨m.faces.getD q.f (0, 0, 0), by simp only [List.getD, List.getElem?_eq_getElem h1, Option.getD_some]; exact List.getElem_mem h1,
    (q.s : K) * (q.all : K)⁻¹, (q.t : K) * (q.all : K)⁻¹, (q.u : K) * (q.all : K)⁻¹, OrderedRing.mul_nonneg k2 (by grind), OrderedRing.mul_nonneg k3 (by grind),
    OrderedRing.mul_nonneg k4 (by grind), by grind, ?_⟩)
  simp only [Spot.at, Spot.times, P.from, cast_add, cast_mul]; congr 1 <;> grind
/-- **What is refused is too close**: here are two points, one of each part, nearer than `d`. -/
theorem gap_refused (A B : Mesh) (d : Int) (p q : Spot) (h : tightAt A B d p q = true) : ¬ Apart (d : K) (A.solid : V K → Prop) B.solid := by
  simp only [tightAt, Bool.and_eq_true, beq_iff_eq, decide_eq_true_eq] at h
  obtain ⟨⟨⟨h1, h2⟩, h3⟩, h4⟩ := h
  intro a
  have far := a (p.at A) (q.at B) (spot_solid p A h1) (spot_solid q B h2)
  have k := cast_lt (K := K) h4
  have w : 0 < (p.all : K) := by simp only [Spot.sane, Bool.and_eq_true, decide_eq_true_eq] at h1; have := cast_lt (K := K) h1.2; rwa [cast_zero] at this
  have inv : 0 < (p.all : K)⁻¹ := (Field.IsOrdered.inv_pos_iff).2 w
  have one : (p.all : K) * (p.all : K)⁻¹ = 1 := Field.mul_inv_cancel (by grind)
  simp only [P.dot, P.sub, cast_add, cast_mul, cast_sub] at k
  simp only [dist, Spot.at, ← h3] at far
  generalize ((p.times A).x : K) = a1 at *; generalize ((p.times A).y : K) = a2 at *; generalize ((p.times A).z : K) = a3 at *
  generalize ((q.times B).x : K) = b1 at *; generalize ((q.times B).y : K) = b2 at *; generalize ((q.times B).z : K) = b3 at *
  generalize (p.all : K) = n at *; generalize hi : n⁻¹ = i at *
  have e : ∀ x y : K, x / n - y / n = (x - y) * i := by intro x y; subst hi; grind
  rw [e, e, e] at far
  have m := OrderedRing.mul_pos (OrderedRing.mul_pos inv inv) (show 0 < (d : K) * d * (n * n) - ((a1 - b1) * (a1 - b1) + (a2 - b2) * (a2 - b2) + (a3 - b3) * (a3 - b3)) by grind)
  have g : i * i * ((d : K) * d * (n * n)) = d * d := by
    have : i * i * ((d : K) * d * (n * n)) = d * d * (n * i) * (n * i) := by grind
    rw [this, one]; grind
  grind
/-- The place is within both parts, as a ray from it tells for each. Then their skins may well be far apart. -/
def sharedAt (A B : Mesh) (d : Int) (w e : P) : Bool :=
  decide (0 < d) && A.fairAt e w && decide (0 < A.windsAt e w) && B.fairAt e w && decide (0 < B.windsAt e w)
/-- **What is refused for being shared has no gap at all.** -/
theorem shared_refused (A B : Mesh) (d : Int) (w e : P) (h : sharedAt A B d w e = true) : ¬ Apart (d : K) (A.solid : V K → Prop) B.solid := by
  simp only [sharedAt, Bool.and_eq_true, decide_eq_true_eq] at h
  obtain ⟨⟨⟨⟨h0, h1⟩, h2⟩, h3⟩, h4⟩ := h
  intro a
  have far := a w.v w.v (solid_at A e w h1 h2) (solid_at B e w h3 h4)
  have := cast_lt (K := K) (Int.mul_pos h0 h0)
  rw [dist_self] at far; rw [cast_zero, cast_mul] at this; grind

/-! ## It fits in 128 bits -/
/-- With corners up to 2³¹ ticks from the middle, directions up to 2²⁶ and widths up to 2⁶⁰, no sum of the check of planes is longer. -/
theorem apart_fits (n a : P) (d k m : Int) (hn : n.under (2^26)) (ha : a.under (2^31)) (d0 : 0 ≤ d) (d1 : d ≤ 2^31) (k0 : -(2^60) ≤ k) (k1 : k ≤ 2^60)
    (m0 : 0 ≤ m) (m1 : m ≤ 2^60) : (-(2^59) ≤ n.dot a ∧ n.dot a ≤ 2^59) ∧ k + m ≤ 2^61 ∧ m*m ≤ 2^120 ∧ 0 ≤ d*d * n.dot n ∧ d*d * n.dot n ≤ 2^116 := by
  obtain ⟨n1, n2, n3, n4, n5, n6⟩ := hn; obtain ⟨a1, a2, a3, a4, a5, a6⟩ := ha
  have p1 := fits_mul n1 n2 a1 a2; have p2 := fits_mul n3 n4 a3 a4; have p3 := fits_mul n5 n6 a5 a6
  have q1 := fits_mul n1 n2 n1 n2; have q2 := fits_mul n3 n4 n3 n4; have q3 := fits_mul n5 n6 n5 n6
  have sq : ∀ x : Int, 0 ≤ x*x := fun x => by
    rcases Int.le_total 0 x with h | h
    · exact Int.mul_nonneg h h
    · have := Int.mul_nonneg (show 0 ≤ -x by omega) (show 0 ≤ -x by omega); grind
  have z1 := sq n.x; have z2 := sq n.y; have z3 := sq n.z
  have mm := fits_mul (a := m) (b := m) (m := 2^60) (n := 2^60) (by omega) m1 (by omega) m1
  have dd := fits_mul (a := d) (b := d) (m := 2^31) (n := 2^31) (by omega) d1 (by omega) d1
  have d2 := Int.mul_nonneg d0 d0
  have e : 0 ≤ n.dot n ∧ n.dot n ≤ 2^54 := by simp only [P.dot]; omega
  have w := fits_mul (a := d*d) (b := n.dot n) (m := 2^62) (n := 2^54) (by omega) (by omega) (by omega) e.2
  refine ⟨by simp only [P.dot]; omega, by omega, by omega, Int.mul_nonneg d2 e.1, by omega⟩
/-- With shares up to 2²⁰ of a whole, neither is one of the check of two places. -/
theorem tight_fits (s t u : Int) (a b c : Int) (s0 : 0 ≤ s) (t0 : 0 ≤ t) (u0 : 0 ≤ u) (all : s + t + u ≤ 2^20)
    (a0 : -(2^31) ≤ a) (a1 : a ≤ 2^31) (b0 : -(2^31) ≤ b) (b1 : b ≤ 2^31) (c0 : -(2^31) ≤ c) (c1 : c ≤ 2^31) :
    -(2^53) ≤ s*a + t*b + u*c ∧ s*a + t*b + u*c ≤ 2^53 := by
  have p1 := fits_mul (a := s) (b := a) (m := 2^20) (n := 2^31) (by omega) (by omega) a0 a1
  have p2 := fits_mul (a := t) (b := b) (m := 2^20) (n := 2^31) (by omega) (by omega) b0 b1
  have p3 := fits_mul (a := u) (b := c) (m := 2^20) (n := 2^31) (by omega) (by omega) c0 c1
  omega
end Geo
#print axioms Geo.beside_open
#print axioms Geo.on_joined
#print axioms Geo.on_corners
#print axioms Geo.up_to
#print axioms Geo.from_on
#print axioms Geo.pairs_sound
#print axioms Geo.corner_beside
#print axioms Geo.beside_free
#print axioms Geo.walked_sound
#print axioms Geo.all_out
#print axioms Geo.gap_sound
#print axioms Geo.spot_solid
#print axioms Geo.gap_refused
#print axioms Geo.shared_refused
#print axioms Geo.apart_fits
#print axioms Geo.tight_fits
