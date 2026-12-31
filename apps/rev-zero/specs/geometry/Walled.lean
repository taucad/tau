import Moved
import Wall
/-! What a mesh shows of the exact solid it was made for. No face of that solid is further from its triangles than a number that is
known for each. So a region that is full, or free, with that much to spare is so in the exact solid too. Core Lean only.

`Mesh.fillsAt` and `Mesh.wallFillsAt` are the checks, and `shows_exactly` in `core/src/claims/triangles.rs` does the same in the app. -/
namespace Geo
open Lean Grind
attribute [local instance] Ring.intCast Semiring.natCast
variable {K : Type} [Number K]

/-! ## With some to spare -/
/-- A region with a border `e` wide. -/
def Zone.grown (z : Zone) (e : Int) : Zone := ⟨z.round, ⟨z.lo.x - (if z.round.1 then 0 else e), z.lo.y - (if z.round.2.1 then 0 else e), z.lo.z - (if z.round.2.2 then 0 else e)⟩,
  ⟨z.hi.x + e, z.hi.y + e, z.hi.z + e⟩, z.r + e⟩
theorem within_step (x y e : K) (he : 0 ≤ e) (h : (x - y)*(x - y) ≤ e*e) : x - e ≤ y ∧ y ≤ x + e := by
  constructor
  · by_cases c : 0 ≤ x - y
    · have := le_of_sq_le he h; grind
    · grind
  · by_cases c : 0 ≤ y - x
    · have := le_of_sq_le (a := y - x) he (by grind); grind
    · grind
/-- Lengths add up to no more than their sum. -/
theorem round_step (b : Bool × Bool × Bool) (v w : V K) (r e : K) (hr : 0 ≤ r) (he : 0 < e) (h1 : sq3 b v < r*r) (h2 : sq3 b w ≤ e*e) :
    sq3 b (v.plus 1 w) < (r + e)*(r + e) := by
  have eq : sq3 b (v.plus 1 w) = sq3 b v + 2 * mix3 b v w + sq3 b w := by
    obtain ⟨b1, b2, b3⟩ := b
    unfold sq3 mix3; cases b1 <;> cases b2 <;> cases b3 <;> simp only [Bool.false_eq_true, ite_true, ite_false, V.plus] <;> grind
  have m := mix3_le b v w
  have n1 := sq3_nonneg b v; have n2 := sq3_nonneg b w
  rw [eq]
  generalize sq3 b v = A at *; generalize sq3 b w = B at *; generalize mix3 b v w = C at *
  have k1 := OrderedRing.mul_nonneg n2 (show 0 ≤ r*r - A by grind)
  have k2 := OrderedRing.mul_nonneg (show 0 ≤ r*r by exact square_nonneg r) (show 0 ≤ e*e - B by grind)
  have k3 : C ≤ r*e := le_of_sq_le (OrderedRing.mul_nonneg hr (by grind)) (by grind)
  grind
theorem grown_inside (z : Zone) (e : Int) (he : 0 < e) (hr : 0 ≤ z.r) (p q : V K) (h : z.inside p) (n : far2 p q ≤ (e : K)*(e : K)) : (z.grown e).inside q := by
  have e0 : 0 < (e : K) := by have := cast_lt (K := K) he; rwa [cast_zero] at this
  have r0 : 0 ≤ (z.r : K) := by have := cast_le (K := K) hr; rwa [cast_zero] at this
  have sx := square_nonneg (p.x - q.x); have sy := square_nonneg (p.y - q.y); have sz := square_nonneg (p.z - q.z)
  simp only [far2] at n
  obtain ⟨hx, hy, hz, h4⟩ := h
  refine ⟨fun k => ?_, fun k => ?_, fun k => ?_, fun k => ?_⟩
  · have := within_step p.x q.x e (by grind) (by grind); have := hx k
    simp only [Zone.grown, cast_sub, cast_add] at *; grind
  · have := within_step p.y q.y e (by grind) (by grind); have := hy k
    simp only [Zone.grown, cast_sub, cast_add] at *; grind
  · have := within_step p.z q.z e (by grind) (by grind); have := hz k
    simp only [Zone.grown, cast_sub, cast_add] at *; grind
  · have a := h4 k
    rw [Zone.off_eq] at a
    have st := round_step z.round (p.plus (-1) z.lo.v) (q.plus (-1) p) z.r e r0 e0 a (by
      obtain ⟨b1, b2, b3⟩ := z.round
      unfold sq3; cases b1 <;> cases b2 <;> cases b3 <;> simp only [Bool.false_eq_true, ite_true, ite_false, V.plus] <;> grind)
    rw [Zone.off_eq]
    have same : sq3 (z.grown e).round (q.plus (-1) (z.grown e).lo.v) = sq3 z.round ((p.plus (-1) z.lo.v).plus 1 (q.plus (-1) p)) := by
      simp only [Zone.grown]; generalize z.round = b
      obtain ⟨b1, b2, b3⟩ := b
      unfold sq3; cases b1 <;> cases b2 <;> cases b3 <;> simp only [Bool.false_eq_true, ite_true, ite_false, V.plus, P.v, cast_sub, cast_zero] <;> grind
    rw [same]; simp only [Zone.grown, cast_add]; exact st

/-! ## The checks -/
/-- Each triangle keeps its own distance `e` from the region. -/
def Zone.spares (z : Zone) (e : Int) (n a b c : P) : Bool := decide (1 ≤ e) && (z.grown e).parted n a b c
/-- Or it lies in the hole of a tube, as far from its wall. -/
def Zone.sparesWall (z : Zone) (h e : Int) (n a b c : P) : Bool := decide (1 ≤ e) && ((z.grown e).parted n a b c ||
  (decide (e ≤ h) && decide (sq3P z.round (a.sub z.lo) ≤ (h-e)*(h-e)) && decide (sq3P z.round (b.sub z.lo) ≤ (h-e)*(h-e)) && decide (sq3P z.round (c.sub z.lo) ≤ (h-e)*(h-e))))
/-- All of the region is material of the exact solid, or none is. `far` and `planes` hold one for each triangle. -/
def Mesh.fillsAt (m : Mesh) (z : Zone) (far : List Int) (planes : List P) (w d : P) (isFull : Bool) : Bool :=
  m.closed && decide (0 ≤ z.r) && decide (m.faces.length ≤ (far.zip planes).length)
  && ((m.faces.zip (far.zip planes)).all fun f => z.spares f.2.1 f.2.2 (m.corner f.1.1) (m.corner f.1.2.1) (m.corner f.1.2.2))
  && z.holds w && m.fairAt d w && decide (0 < m.windsAt d w) == isFull
/-- The same of the wall round a hole. -/
def Mesh.wallFillsAt (m : Mesh) (z : Zone) (t : Axis) (h : Int) (far : List Int) (planes : List P) (g : P × P) (l : List (P × P)) (k : P × P) (r : List (P × P)) (isFull : Bool) : Bool :=
  m.closed && decide (0 ≤ z.r) && z.round == t.round && decide (0 ≤ h) && decide (m.faces.length ≤ (far.zip planes).length)
  && ((m.faces.zip (far.zip planes)).all fun f => z.sparesWall h f.2.1 f.2.2 (m.corner f.1.1) (m.corner f.1.2.1) (m.corner f.1.2.2))
  && ringOk h (z.across t g.1) (l.map fun s => z.across t s.1) (z.across t k.1) (r.map fun s => z.across t s.1)
  && ((g :: l) ++ (k :: r)).all fun s => z.holds s.1 && m.fairAt s.2 s.1 && decide (0 < m.windsAt s.2 s.1) == isFull
def Mesh.tri (m : Mesh) (f : Nat × Nat × Nat) : Tri K := ((m.corner f.1).v, (m.corner f.2.1).v, (m.corner f.2.2).v)
/-- `far` holds for each triangle no less than how far the exact skin is from it. -/
def Mesh.knows (m : Mesh) (e : Tri K → K) (far : List Int) : Prop := ∀ g ∈ m.faces.zip far, e (m.tri g.1) * e (m.tri g.1) ≤ (g.2 : K) * g.2

/-! ## What they show -/
theorem grown_more (z : Zone) (e : Int) (he : 1 ≤ e) (p : V K) (h : (z.grown 1).inside p) (hr : 0 ≤ z.r) : (z.grown e).inside p := by
  have he := cast_le (K := K) he
  have r0 := cast_le (K := K) hr; rw [cast_zero] at r0
  obtain ⟨hx, hy, hz, h4⟩ := h
  refine ⟨fun k => ?_, fun k => ?_, fun k => ?_, fun k => ?_⟩
  · have := hx k; simp only [Zone.grown] at k; simp only [Zone.grown, k, cast_sub, cast_add] at *; grind
  · have := hy k; simp only [Zone.grown] at k; simp only [Zone.grown, k, cast_sub, cast_add] at *; grind
  · have := hz k; simp only [Zone.grown] at k; simp only [Zone.grown, k, cast_sub, cast_add] at *; grind
  · have a := h4 k
    have same : (z.grown e).off p = (z.grown 1).off p := by
      rw [Zone.off_eq, Zone.off_eq]; simp only [Zone.grown]; generalize z.round = b
      obtain ⟨b1, b2, b3⟩ := b
      unfold sq3; cases b1 <;> cases b2 <;> cases b3 <;> simp only [Bool.false_eq_true, ite_true, ite_false, V.plus, P.v]
    rw [same]
    have : ((z.grown 1).r : K) = z.r + (1 : Int) := by simp only [Zone.grown, cast_add]
    have k2 : ((z.grown e).r : K) = z.r + e := by simp only [Zone.grown, cast_add]
    have one := cast_le (K := K) (show (0 : Int) ≤ 1 by omega); rw [cast_zero] at one
    rw [this] at a; rw [k2]
    have := sq_le (a := (z.r : K) + (1 : Int)) (b := (z.r : K) + e) (by grind) (by grind)
    grind
theorem zone_grown (z : Zone) (p : V K) (hr : 0 ≤ z.r) (h : z.inside p) : (z.grown 1).inside p :=
  grown_inside z 1 (by omega) hr p p h (by have := square_nonneg ((1 : Int) : K); simp only [far2]; grind)
theorem parted_way (z : Zone) (n a b c : P) (h : z.parted n a b c = true) (q : V K) (hq : z.inside q) :
    ∀ x ∈ [(a.v : V K), b.v, c.v], V.dot (n.v : V K) q < V.dot n.v x := by
  simp only [Zone.parted, Bool.and_eq_true, bne_iff_ne] at h
  intro x hx
  simp only [List.mem_cons, List.not_mem_nil, or_false] at hx
  rcases hx with rfl | rfl | rfl
  · exact beyond_sound z n _ h.1.1.1 h.1.1.2 q hq
  · exact beyond_sound z n _ h.1.1.1 h.1.2 q hq
  · exact beyond_sound z n _ h.1.1.1 h.2 q hq
/-- What is known for one triangle: a number that is large enough, and a plane. -/
theorem known (m : Mesh) (e : Tri K → K) (far : List Int) (planes : List P) (n : m.faces.length ≤ (far.zip planes).length) (k : m.knows e far)
    (f : Tri K) (hf : f ∈ m.tris) : ∃ g ∈ m.faces.zip (far.zip planes), f = m.tri g.1 ∧ e f * e f ≤ (g.2.1 : K) * g.2.1 := by
  obtain ⟨g, hg, rfl⟩ := List.mem_map.1 hf
  obtain ⟨⟨u, v⟩, hn⟩ := zipped _ _ n g hg
  refine ⟨(g, u, v), hn, rfl, k (g, u) ?_⟩
  obtain ⟨i, hi, eq⟩ := List.mem_iff_getElem.1 hn
  simp only [List.getElem_zip, Prod.mk.injEq] at eq
  simp only [List.length_zip] at hi
  exact List.mem_iff_getElem.2 ⟨i, by simp only [List.length_zip]; omega, by simp only [List.getElem_zip, eq.1, eq.2.1]⟩
/-- **This wall is there, in the exact solid, or this room**: `isFull` says which. -/
theorem fills_sound (S : V K → Prop) (m : Mesh) (e : Tri K → K) (st : Stands S m e) (z : Zone) (far : List Int) (k : m.knows e far) (planes : List P) (w d : P) (isFull : Bool)
    (ok : m.fillsAt z far planes w d isFull = true) (p : V K) (hp : z.inside p) : S p ↔ isFull = true := by
  simp only [Mesh.fillsAt, Bool.and_eq_true, beq_iff_eq, decide_eq_true_eq] at ok
  obtain ⟨⟨⟨⟨⟨⟨h1, h0⟩, h2⟩, h3⟩, h4⟩, h5⟩, h6⟩ := ok
  have each : ∀ f ∈ m.tris (K := K), ∃ g : Int, ∃ n : V K, 1 ≤ g ∧ e f * e f ≤ (g : K) * g ∧ ∀ q, (z.grown g).inside q → ∀ x ∈ [f.1, f.2.1, f.2.2], V.dot n q < V.dot n x := by
    intro f hf
    obtain ⟨g, hg, rfl, far⟩ := known m e far planes h2 k f hf
    have := List.all_eq_true.1 h3 g hg
    simp only [Zone.spares, Bool.and_eq_true, decide_eq_true_eq] at this
    exact ⟨g.2.1, g.2.2.v, this.1, far, fun q hq => parted_way _ _ _ _ _ this.2 q hq⟩
  have same := stands_same S m e st h1 (z.grown 1).inside (z.grown 1).open
    (fun f hf => by obtain ⟨g, n, a, _, b⟩ := each f hf; exact ⟨n, fun q hq => b q (grown_more z g a q hq h0)⟩)
    w.v d.v (zone_grown z _ h0 (holds_sound z w h4)) (fair_at m d w h5) ((1 : Int) : K) (by have := cast_lt (K := K) (show (0 : Int) < 1 by omega); rwa [cast_zero] at this)
    p (fun q hq => grown_inside z 1 (by omega) h0 p q hp hq)
    (fun f hf => by obtain ⟨g, n, a, c, b⟩ := each f hf; exact ⟨n, fun q hq => b q (grown_inside z g (by omega) h0 p q hp (by grind))⟩)
  rw [same, winds_at, ← h6, decide_eq_true_eq]
/-- **The same for the wall round a hole.** -/
theorem wall_fills_sound (S : V K → Prop) (m : Mesh) (e : Tri K → K) (st : Stands S m e) (z : Zone) (t : Axis) (h : Int) (far : List Int) (k0 : m.knows e far) (planes : List P)
    (g k : P × P) (l r : List (P × P)) (isFull : Bool) (ok : m.wallFillsAt z t h far planes g l k r isFull = true) (p : V K) (hp : z.inside p)
    (out : (h : K) * h < z.off p) : S p ↔ isFull = true := by
  simp only [Mesh.wallFillsAt, Bool.and_eq_true, beq_iff_eq, decide_eq_true_eq] at ok
  obtain ⟨⟨⟨⟨⟨⟨⟨h1, h0⟩, h2⟩, h3⟩, h4⟩, h5⟩, h6⟩, h7⟩ := ok
  rw [Zone.off_eq] at out
  have h3' := cast_le (K := K) h3; rw [cast_zero] at h3'
  have hs := h2 ▸ Axis.sq t (p.plus (-1) z.lo.v)
  have q1 := Number.sqrt_nonneg (sq3 z.round (p.plus (-1) z.lo.v))
  have q2 := Number.sqrt_sq (sq3 z.round (p.plus (-1) z.lo.v)) (sq3_nonneg _ _)
  generalize Number.sqrt (sq3 z.round (p.plus (-1) z.lo.v)) = s at *
  have up : (h : K) < s := by
    refine Classical.byContradiction fun c => ?_
    have := sq_le q1 (show s ≤ (h : K) by grind); grind
  have s0 : 0 < s := by grind
  have one := cast_lt (K := K) (show (0 : Int) < 1 by omega); rw [cast_zero] at one
  obtain ⟨c, hc, see⟩ := ring_sees h h3 _ _ _ _ h6 (t.a (p.plus (-1) z.lo.v)) (t.b (p.plus (-1) z.lo.v)) s q1 (by rw [q2]; exact hs) s0
  -- What lies beyond the edge of the hole, seen from the middle through `p`.
  let n := onlyRound z.round (p.plus (-1) z.lo.v)
  let R : V K → Prop := fun q => (z.grown 1).inside q ∧ dotV n (z.lo.v : V K) + (h - (1 : Int)) * s < dotV n q
  have o : Open R := (z.grown 1).open.both (open_half n _)
  have at_ : ∀ q : V K, dotV n q = dotV n (z.lo.v : V K) + mix3 z.round (p.plus (-1) z.lo.v) (q.plus (-1) z.lo.v) := fun q => only_dot _ _ _ _
  -- No further than `u` from `p` is no further than that along the way.
  have near : ∀ (u : K) (q : V K), 0 < u → far2 p q ≤ u * u → dotV n (z.lo.v : V K) + s * s - u * s ≤ dotV n q := by
    intro u q hu hq
    have c := mix3_le z.round (p.plus (-1) z.lo.v) (p.plus (-1) q)
    have e1 : mix3 z.round (p.plus (-1) z.lo.v) (q.plus (-1) z.lo.v) = s * s - mix3 z.round (p.plus (-1) z.lo.v) (p.plus (-1) q) := by
      rw [q2]; obtain ⟨b1, b2, b3⟩ := z.round
      unfold sq3 mix3; cases b1 <;> cases b2 <;> cases b3 <;> simp only [Bool.false_eq_true, ite_true, ite_false, V.plus] <;> grind
    have e2 : sq3 z.round (p.plus (-1) q) ≤ u * u := by
      have sx := square_nonneg (p.x - q.x); have sy := square_nonneg (p.y - q.y); have sz := square_nonneg (p.z - q.z)
      simp only [far2] at hq; obtain ⟨b1, b2, b3⟩ := z.round
      unfold sq3; cases b1 <;> cases b2 <;> cases b3 <;> simp only [Bool.false_eq_true, ite_true, ite_false, V.plus] <;> grind
    rw [at_ q, e1]; rw [← q2] at c
    generalize mix3 z.round (p.plus (-1) z.lo.v) (p.plus (-1) q) = v at *
    generalize sq3 z.round (p.plus (-1) q) = y at *
    have m1 := OrderedRing.mul_nonneg (square_nonneg s) (show 0 ≤ u * u - y by grind)
    have := le_of_sq_le (a := v) (b := u * s) (OrderedRing.mul_nonneg (by grind) q1) (by grind)
    grind
  have each : ∀ f ∈ m.tris (K := K), ∃ g : Int, ∃ v : V K, 1 ≤ g ∧ e f * e f ≤ (g : K) * g ∧
      ∀ q, (z.grown g).inside q → dotV n (z.lo.v : V K) + (h - g) * s < dotV n q → ∀ x ∈ [f.1, f.2.1, f.2.2], V.dot v q < V.dot v x := by
    intro f hf
    obtain ⟨g, hg, rfl, far⟩ := known m e far planes h4 k0 f hf
    have := List.all_eq_true.1 h5 g hg
    simp only [Zone.sparesWall, Bool.and_eq_true, Bool.or_eq_true, decide_eq_true_eq] at this
    rcases this with ⟨a, b | ⟨⟨⟨x0, x1⟩, x2⟩, x3⟩⟩
    · exact ⟨g.2.1, g.2.2.v, a, far, fun q hq _ => parted_way _ _ _ _ _ b q hq⟩
    · have neg : ∀ q : V K, V.dot ((⟨0, 0, 0⟩ : V K).plus (-1) n) q = - dotV n q := by intro q; simp only [V.dot, dotV, V.plus]; grind
      have x0 := cast_le (K := K) x0
      have low : ∀ a : P, sq3P z.round (a.sub z.lo) ≤ (h-g.2.1)*(h-g.2.1) → dotV n (a.v : V K) ≤ dotV n (z.lo.v : V K) + (h - g.2.1) * s := by
        intro a ha
        have ha := cast_le (K := K) ha
        rw [← sq3_v, ← sub_v, cast_mul, cast_sub] at ha
        have cs := mix3_le z.round (p.plus (-1) z.lo.v) ((a.v : V K).plus (-1) z.lo.v)
        rw [at_ a.v]
        rw [← q2] at cs
        generalize mix3 z.round (p.plus (-1) z.lo.v) ((a.v : V K).plus (-1) z.lo.v) = u at *
        generalize sq3 z.round ((a.v : V K).plus (-1) z.lo.v) = w at *
        have v0 : 0 ≤ (h : K) - (g.2.1 : K) := by grind
        generalize (h : K) - (g.2.1 : K) = v at *
        have m1 := OrderedRing.mul_nonneg (square_nonneg s) (show 0 ≤ v * v - w by grind)
        have : u ≤ v * s := le_of_sq_le (OrderedRing.mul_nonneg v0 q1) (by grind)
        grind
      refine ⟨g.2.1, (⟨0, 0, 0⟩ : V K).plus (-1) n, a, far, fun q _ hq x hx => ?_⟩
      rw [neg, neg]
      simp only [Mesh.tri, List.mem_cons, List.not_mem_nil, or_false] at hx
      rcases hx with rfl | rfl | rfl
      · have := low _ x1; grind
      · have := low _ x2; grind
      · have := low _ x3; grind
  have back : ∃ c' ∈ (g :: l) ++ (k :: r), c = z.across t c'.1 := by
    rw [show z.across t g.1 :: l.map (fun s => z.across t s.1) ++ z.across t k.1 :: r.map (fun s => z.across t s.1)
      = ((g :: l) ++ (k :: r)).map fun s => z.across t s.1 by simp] at hc
    obtain ⟨c', a, b⟩ := List.mem_map.1 hc; exact ⟨c', a, b.symm⟩
  obtain ⟨⟨w, d⟩, hw, ew⟩ := back
  have ok := List.all_eq_true.1 h7 (w, d) hw
  simp only [Bool.and_eq_true, beq_iff_eq] at ok
  have os := OrderedRing.mul_pos one s0
  have ps := OrderedRing.mul_pos s0 (show 0 < s - (h : K) by grind)
  have hwR : R w.v := ⟨zone_grown z _ h0 (holds_sound z w ok.1.1), by
    rw [at_ w.v, h2, Axis.mix, sub_v, Axis.a_v, Axis.b_v]; subst ew; simp only [Zone.across] at see; grind⟩
  have same := stands_same S m e st h1 R o
    (fun f hf => by
      obtain ⟨g, v, a, _, b⟩ := each f hf
      refine ⟨v, fun q hq => b q (grown_more z g a q hq.1 h0) ?_⟩
      have a := cast_le (K := K) a
      have := OrderedRing.mul_nonneg q1 (show 0 ≤ (g : K) - (1 : Int) by grind)
      have := hq.2; grind)
    w.v d.v hwR (fair_at m d w ok.1.2) ((1 : Int) : K) one p
    (fun q hq => ⟨grown_inside z 1 (by omega) h0 p q hp hq, by have := near _ q one hq; grind⟩)
    (fun f hf => by
      obtain ⟨g, v, a, c, b⟩ := each f hf
      have g0 := cast_lt (K := K) (show (0 : Int) < g by omega); rw [cast_zero] at g0
      exact ⟨v, fun q hq => b q (grown_inside z g (by omega) h0 p q hp (by grind)) (by have := near g q g0 (by grind); grind)⟩)
  rw [same, winds_at, ← ok.2, decide_eq_true_eq]

/-! ## Nothing outside -/
theorem round_step_or (b : Bool × Bool × Bool) (v w : V K) (r e : K) (hr : 0 ≤ r) (he : 0 ≤ e) (h1 : sq3 b v ≤ r*r) (h2 : sq3 b w ≤ e*e) :
    sq3 b (v.plus 1 w) ≤ (r + e)*(r + e) := by
  have eq : sq3 b (v.plus 1 w) = sq3 b v + 2 * mix3 b v w + sq3 b w := by
    obtain ⟨b1, b2, b3⟩ := b
    unfold sq3 mix3; cases b1 <;> cases b2 <;> cases b3 <;> simp only [Bool.false_eq_true, ite_true, ite_false, V.plus] <;> grind
  have m := mix3_le b v w
  have n1 := sq3_nonneg b v; have n2 := sq3_nonneg b w
  rw [eq]
  generalize sq3 b v = A at *; generalize sq3 b w = B at *; generalize mix3 b v w = C at *
  have k1 := OrderedRing.mul_nonneg n2 (show 0 ≤ r*r - A by grind)
  have k2 := OrderedRing.mul_nonneg (show 0 ≤ r*r by exact square_nonneg r) (show 0 ≤ e*e - B by grind)
  have k3 : C ≤ r*e := le_of_sq_le (OrderedRing.mul_nonneg hr he) (by grind)
  grind
theorem grown_within (z : Zone) (e : Int) (he : 0 ≤ e) (hr : 0 ≤ z.r) (p q : V K) (h : z.within p) (n : far2 p q ≤ (e : K)*(e : K)) : (z.grown e).within q := by
  have e0 : 0 ≤ (e : K) := by have := cast_le (K := K) he; rwa [cast_zero] at this
  have r0 : 0 ≤ (z.r : K) := by have := cast_le (K := K) hr; rwa [cast_zero] at this
  have sx := square_nonneg (p.x - q.x); have sy := square_nonneg (p.y - q.y); have sz := square_nonneg (p.z - q.z)
  simp only [far2] at n
  obtain ⟨hx, hy, hz, h4⟩ := h
  refine ⟨fun k => ?_, fun k => ?_, fun k => ?_, fun k => ?_⟩
  · have := within_step p.x q.x e (by grind) (by grind); have := hx k
    simp only [Zone.grown, cast_sub, cast_add] at *; grind
  · have := within_step p.y q.y e (by grind) (by grind); have := hy k
    simp only [Zone.grown, cast_sub, cast_add] at *; grind
  · have := within_step p.z q.z e (by grind) (by grind); have := hz k
    simp only [Zone.grown, cast_sub, cast_add] at *; grind
  · have a := h4 k
    rw [Zone.off_eq] at a
    have st := round_step_or z.round (p.plus (-1) z.lo.v) (q.plus (-1) p) z.r e r0 e0 a (by
      obtain ⟨b1, b2, b3⟩ := z.round
      unfold sq3; cases b1 <;> cases b2 <;> cases b3 <;> simp only [Bool.false_eq_true, ite_true, ite_false, V.plus] <;> grind)
    rw [Zone.off_eq]
    have same : sq3 (z.grown e).round (q.plus (-1) (z.grown e).lo.v) = sq3 z.round ((p.plus (-1) z.lo.v).plus 1 (q.plus (-1) p)) := by
      simp only [Zone.grown]; generalize z.round = b
      obtain ⟨b1, b2, b3⟩ := b
      unfold sq3; cases b1 <;> cases b2 <;> cases b3 <;> simp only [Bool.false_eq_true, ite_true, ite_false, V.plus, P.v, cast_sub, cast_zero] <;> grind
    rw [same]; simp only [Zone.grown, cast_add]; exact st
/-- **All of the exact solid is within the region**, when each corner of the mesh is, with the largest number to spare. -/
theorem all_within (S : V K → Prop) (m : Mesh) (e : Tri K → K) (st : Stands S m e) (z : Zone) (far : Int) (h0 : 0 ≤ far) (hr : 0 ≤ z.r)
    (k : ∀ f ∈ m.tris, e f * e f ≤ (far : K) * far) (ok : ∀ f ∈ m.tris (K := K), ∀ x ∈ [f.1, f.2.1, f.2.2], z.within x) (p : V K) (hp : S p) : (z.grown far).within p := by
  refine Classical.byContradiction fun c => ?_
  obtain ⟨n, hn⟩ := outside_way _ p c
  have before : ∀ f ∈ m.tris (K := K), ∀ q, far2 p q ≤ (far : K) * far → ∀ x ∈ [f.1, f.2.1, f.2.2], dotV n x < dotV n q := by
    intro f hf q hq x hx
    have := hn (x.plus 1 (p.plus (-1) q)) (grown_within z far h0 hr x _ (ok f hf x hx) (by simp only [far2, V.plus] at *; grind))
    simp only [dotV, V.plus] at *; grind
  have clear : ∀ f ∈ m.tris (K := K), Clear (e f) p f := fun f hf => ⟨(⟨0, 0, 0⟩ : V K).plus (-1) n, fun q hq x hx => by
    have := before f hf q (by have := k f hf; grind) x hx
    simp only [V.dot, dotV, V.plus] at *; grind⟩
  obtain ⟨cut, go, hc, hm, tell⟩ := st p clear
  obtain ⟨u, hu⟩ := some_way (⟨1, 0, 0⟩ :: planesOf (goneOf cut go p ++ placesOf cut go p))
  have one := OrderedRing.zero_lt_one (R := K)
  -- Away from all of it, one way or the other.
  obtain ⟨d, hd, up⟩ : ∃ d : V K, (∀ x ∈ (⟨1, 0, 0⟩ : V K) :: planesOf (goneOf cut go p ++ placesOf cut go p), x ≠ ⟨0, 0, 0⟩ → V.dot x d ≠ 0) ∧ 0 ≤ V.dot n d := by
    by_cases a : 0 ≤ V.dot n u
    · exact ⟨u, hu, a⟩
    · refine ⟨(⟨0, 0, 0⟩ : V K).plus (-1) u, fun x hx nz => ?_, ?_⟩
      · have := hu x hx nz; simp only [V.dot, V.plus] at *; grind
      · simp only [V.dot, V.plus] at *; grind
  have dz : d ≠ ⟨0, 0, 0⟩ := fun z => hd _ List.mem_cons_self (by intro h; simp only [V.mk.injEq] at h; grind) (by rw [z]; simp only [V.dot]; grind)
  have less : ∀ k : List (V K), (∀ a ∈ k, a ∈ goneOf cut go p ++ placesOf cut go p) → Passes d k := by
    intro k hk x hx
    obtain ⟨a, ha, hx⟩ := List.mem_flatMap.1 hx; obtain ⟨b, hb, rfl⟩ := List.mem_map.1 hx
    exact hd _ (List.mem_cons_of_mem _ (mem_planes _ (hk a ha) (hk b hb)))
  have some := (tell d dz (less _ fun a ha => List.mem_append.2 (.inl ha))).1 hp
  rw [moved_same m.tris cut hc e go hm p d dz (less _ fun a ha => List.mem_append.2 (.inr ha)) clear] at some
  have none : countOf m.tris d p = 0 := by
    unfold countOf
    rw [sumOf_same _ (h := fun _ => 0) fun f hf => ?_]
    · generalize (m.tris : List (Tri K)) = l
      induction l with
      | nil => rfl
      | cons _ _ ih => simp only [sumOf] at *; omega
    refine Classical.byContradiction fun nz => ?_
    have b := before f hf p (by have := square_nonneg (far : K); simp only [far2]; grind)
    have way := in_front n d _ _ _ nz (by have := b f.1 (by simp); simp only [V.dot, dotV, V.less] at *; grind)
      (by have := b f.2.1 (by simp); simp only [V.dot, dotV, V.less] at *; grind) (by have := b f.2.2 (by simp); simp only [V.dot, dotV, V.less] at *; grind)
    grind
  omega

/-! ## A cube whose exact shape may be off by 5, or by 40 at its slanted top -/
def cube : Mesh := ⟨#[⟨0, 0, 0⟩, ⟨100, 0, 0⟩, ⟨0, 100, 0⟩, ⟨100, 100, 0⟩, ⟨0, 0, 100⟩, ⟨100, 0, 100⟩, ⟨0, 100, 100⟩, ⟨100, 100, 100⟩],
  [(0, 2, 1), (1, 2, 3), (4, 5, 6), (5, 7, 6), (0, 1, 4), (1, 5, 4), (2, 6, 3), (3, 6, 7), (0, 4, 2), (2, 4, 6), (1, 3, 5), (3, 7, 5)]⟩
def cubeFar : List Int := [5, 5, 40, 40, 5, 5, 5, 5, 5, 5, 5, 5]
def cubePlanes : List P := [⟨0, 0, -1⟩, ⟨0, 0, -1⟩, ⟨0, 0, 1⟩, ⟨0, 0, 1⟩, ⟨0, -1, 0⟩, ⟨0, -1, 0⟩, ⟨0, 1, 0⟩, ⟨0, 1, 0⟩, ⟨-1, 0, 0⟩, ⟨-1, 0, 0⟩, ⟨1, 0, 0⟩, ⟨1, 0, 0⟩]
/-- A block in it, from 5 off the sides to `top`. -/
def blockTo (top : Int) : Zone := ⟨(false, false, false), ⟨5, 5, 5⟩, ⟨95, 95, top⟩, 0⟩
theorem block_there (S : V K → Prop) (e : Tri K → K) (st : Stands S cube e) (k : cube.knows e cubeFar) (p : V K) (hp : (blockTo 60).inside p) : S p :=
  (fills_sound S cube e st (blockTo 60) cubeFar k cubePlanes ⟨50, 40, 30⟩ ⟨1009, 2003, 3989⟩ true (by decide +kernel) p hp).2 rfl
/-- One higher, and it is refused with these planes. -/
theorem higher_refused : cube.fillsAt (blockTo 61) cubeFar cubePlanes ⟨50, 40, 30⟩ ⟨1009, 2003, 3989⟩ true = false := by decide +kernel
/-- **With another shape by the same mesh it is false.** The cube with its top 40 lower is no further off than 40, so the cube shows
what lies 40 within it and is right (`low_block_there`), and nothing may show more. -/
def lowCube : Mesh := ⟨#[⟨0, 0, 0⟩, ⟨100, 0, 0⟩, ⟨0, 100, 0⟩, ⟨100, 100, 0⟩, ⟨0, 0, 60⟩, ⟨100, 0, 60⟩, ⟨0, 100, 60⟩, ⟨100, 100, 60⟩], cube.faces⟩
def lower (v : V K) : V K := ⟨v.x, v.y, v.z * 60 / 100⟩
theorem low_cube_stands : Stands (K := K) lowCube.solid cube (fun _ => 40) := by
  refine mesh_stands cube lowCube (by decide +kernel) ?_ _ _ lower (whole_cut cube (by decide +kernel)) ?_ ?_
  · intro f hf
    simp only [Mesh.tris, lowCube, cube, List.map_cons, List.map_nil, List.mem_cons, List.not_mem_nil, or_false] at hf
    rcases hf with rfl | rfl | rfl | rfl | rfl | rfl | rfl | rfl | rfl | rfl | rfl | rfl <;>
      · intro h; simp only [cross2, V.less, V.mk.injEq] at h
        simp [Mesh.corner, P.v] at h; grind
  · intro g hg t ht x hx
    obtain ⟨s, hs, rfl⟩ := List.mem_map.1 hg
    simp only [List.mem_cons, List.not_mem_nil, or_false] at ht; subst ht
    obtain ⟨f, hf, rfl⟩ := List.mem_map.1 hs
    have low : ∀ f ∈ cube.faces, ∀ i ∈ [f.1, f.2.1, f.2.2], 0 ≤ (cube.corner i).z ∧ (cube.corner i).z ≤ 100 := by decide +kernel
    have near : ∀ i ∈ [f.1, f.2.1, f.2.2], far2 ((cube.corner i).v : V K) (lower (cube.corner i).v) ≤ 40 * 40 := by
      intro i hi
      have k := low f hf i hi
      have a := cast_le (K := K) k.1; have b := cast_le (K := K) k.2
      simp only [far2, lower, P.v]
      generalize ((cube.corner i).z : K) = z at *
      have c := OrderedRing.mul_nonneg (show 0 ≤ z by grind) (show 0 ≤ 100 - z by grind)
      grind
    simp only [List.mem_cons, List.not_mem_nil, or_false] at hx
    rcases hx with rfl | rfl | rfl <;> exact near _ (by simp)
  · rw [whole_flat]
    have same : ∀ f ∈ cube.faces, ∀ i ∈ [f.1, f.2.1, f.2.2], (lowCube.corner i).x = (cube.corner i).x ∧ (lowCube.corner i).y = (cube.corner i).y ∧
        (lowCube.corner i).z * 100 = (cube.corner i).z * 60 := by decide +kernel
    have go : ∀ f ∈ cube.faces, ∀ i ∈ [f.1, f.2.1, f.2.2], ((lowCube.corner i).v : V K) = lower (cube.corner i).v := by
      intro f hf i hi
      obtain ⟨a, b, c⟩ := same f hf i hi
      have c : ((lowCube.corner i).z : K) * 100 = (cube.corner i).z * 60 := by
        have := congrArg (fun x : Int => (x : K)) c; simp only [cast_mul] at this; grind
      simp only [P.v, lower, a, b, V.mk.injEq, true_and]; grind
    simp only [Mesh.tris, List.map_map]
    refine List.map_congr_left fun f hf => ?_
    simp only [Function.comp, Tri.by]
    rw [go f hf _ (by simp), go f hf _ (by simp), go f hf _ (by simp)]
theorem low_block_there (p : V K) (hp : (Zone.mk (false, false, false) ⟨40, 40, 40⟩ ⟨60, 60, 60⟩ 0).inside p) : lowCube.solid p :=
  (fills_sound _ cube _ low_cube_stands _ (List.replicate 12 40) (by intro g hg; have := (List.of_mem_zip hg).2; rw [List.eq_of_mem_replicate this]; show (40 : K) * 40 ≤ ((40 : Int) : K) * ((40 : Int) : K); grind) cubePlanes ⟨50, 45, 50⟩ ⟨1009, 2003, 3989⟩ true (by decide +kernel) p hp).2 rfl
theorem higher_is_false : ¬ ∀ p : V K, (Zone.mk (false, false, false) ⟨40, 40, 40⟩ ⟨60, 60, 62⟩ 0).inside p → lowCube.solid p := by
  intro all
  refine free_sound lowCube ⟨(false, false, false), ⟨40, 40, 60⟩, ⟨60, 60, 62⟩, 0⟩ [⟨0, 0, -1⟩, ⟨0, 0, -1⟩, ⟨0, 0, -1⟩, ⟨0, 0, -1⟩, ⟨0, -1, 0⟩, ⟨0, -1, 0⟩, ⟨0, 1, 0⟩, ⟨0, 1, 0⟩, ⟨-1, 0, 0⟩, ⟨-1, 0, 0⟩, ⟨1, 0, 0⟩, ⟨1, 0, 0⟩]
    ⟨50, 45, 61⟩ ⟨1009, 2003, 3989⟩ (by decide +kernel) (P.v ⟨50, 45, 61⟩) (holds_sound _ _ (by decide +kernel)) (all _ (holds_sound _ _ (by decide +kernel)))
/-- With no number for a triangle nothing is said, and with none that is above zero. -/
theorem no_number_refused : cube.fillsAt (blockTo 60) (cubeFar.take 11) cubePlanes ⟨50, 40, 30⟩ ⟨1009, 2003, 3989⟩ true = false
    ∧ cube.fillsAt (blockTo 60) (0 :: cubeFar.drop 1) cubePlanes ⟨50, 40, 30⟩ ⟨1009, 2003, 3989⟩ true = false := by decide +kernel
end Geo

#print axioms Geo.within_step
#print axioms Geo.round_step
#print axioms Geo.grown_inside
#print axioms Geo.grown_more
#print axioms Geo.zone_grown
#print axioms Geo.parted_way
#print axioms Geo.known
#print axioms Geo.fills_sound
#print axioms Geo.wall_fills_sound
#print axioms Geo.round_step_or
#print axioms Geo.grown_within
#print axioms Geo.all_within
#print axioms Geo.block_there
#print axioms Geo.higher_refused
#print axioms Geo.low_cube_stands
#print axioms Geo.low_block_there
#print axioms Geo.higher_is_false
#print axioms Geo.no_number_refused
