import Reach
/-! Two closed skins that keep their distance, neither of them in the other, belong to two parts that keep it. A point that
both parts held would lead out along a ray, and the skin it meets first would have to lie in the other part. Core Lean only. -/
namespace Geo
open Lean Grind
attribute [local instance] Ring.intCast Semiring.natCast
variable {K : Type} [Number K]

/-! ## What a fair ray close by counts -/
/-- As near to `p` as one likes there is a fair ray that counts `n`. -/
def Mesh.seen (m : Mesh) (n : Int) (p : V K) : Prop := ∀ S, Open S → S p → ∃ q e, S q ∧ m.fair e q ∧ m.winds e q = n
/-- Where no triangle enters, what one ray counts is seen everywhere. -/
theorem seen_all (m : Mesh) (h : m.closed = true) (R : V K → Prop) (o : Open R) (free : ∀ p, R p → ¬ m.skin p)
    (w e : V K) (hw : R w) (fw : m.fair e w) (x : V K) (hx : R x) : m.seen (m.winds e w) x := by
  intro S oS hS
  have way := a_while m.faces (fun f c => detV e ((m.corner f.1).from (x.plus c (w.plus (-1) x))) ((m.corner f.2.1).from (x.plus c (w.plus (-1) x))) ≠ 0 ∧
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
  obtain ⟨k, hk, near⟩ := two_whiles way ((o.both oS).round x (w.plus (-1) x) ⟨hx, hS⟩)
  have ik := half_way k hk
  obtain ⟨go, hR, hS⟩ := near _ ik.1 ik.2
  have fq := fair_free m e _ (free _ hR) go
  exact ⟨_, e, hS, fq, winds_all m h R o free w e hw fw _ e hR fq⟩
theorem seen_spreads (m : Mesh) (h : m.closed = true) (R : V K → Prop) (o : Open R) (free : ∀ p, R p → ¬ m.skin p)
    {n : Int} {x y : V K} (hx : R x) (hy : R y) (s : m.seen n x) : m.seen n y := by
  obtain ⟨q, e, hq, f, c⟩ := s R o hx
  rw [← c]; exact seen_all m h R o free q e hq f y hy
/-- What is seen at a point is what every fair ray from the region counts. -/
theorem seen_counts (m : Mesh) (h : m.closed = true) (R : V K → Prop) (o : Open R) (free : ∀ p, R p → ¬ m.skin p)
    {n : Int} {x y e : V K} (hx : R x) (hy : R y) (s : m.seen n x) (f : m.fair e y) : m.winds e y = n := by
  obtain ⟨q, e', hq, f', c⟩ := s R o hx
  rw [← c]; exact winds_all m h R o free q e' hq f' y e hy f
/-- A point of the solid off its skin sees more than nothing. -/
theorem solid_seen (m : Mesh) (h : m.closed = true) (R : V K → Prop) (o : Open R) (free : ∀ p, R p → ¬ m.skin p)
    {x : V K} (hx : R x) (s : m.solid x) : ∃ n, 0 < n ∧ m.seen n x := by
  obtain ⟨q, hq, s⟩ := s R o hx
  rcases s with s | ⟨d, f, k⟩
  · exact absurd s (free q hq)
  · exact ⟨_, k, seen_all m h R o free q d hq f x hx⟩

/-! ## A ray that is fair for both -/
def sideless (m : Mesh) (d p : V K) : Prop := ∀ f ∈ m.faces, detV d ((m.corner f.1).from p) ((m.corner f.2.1).from p) ≠ 0 ∧
  detV d ((m.corner f.2.1).from p) ((m.corner f.2.2).from p) ≠ 0 ∧ detV d ((m.corner f.2.2).from p) ((m.corner f.1).from p) ≠ 0
theorem fair_sideless {m : Mesh} {d p : V K} (f : m.fair d p) : sideless m d p := fun g hg => ⟨(f g hg).1, (f g hg).2.1, (f g hg).2.2.1⟩
theorem sideless_near (m : Mesh) (g : K → V K × V K)
    (h : ∀ a b : P, (∃ f ∈ m.faces, (a = m.corner f.1 ∧ b = m.corner f.2.1) ∨ (a = m.corner f.2.1 ∧ b = m.corner f.2.2) ∨ (a = m.corner f.2.2 ∧ b = m.corner f.1)) →
      ∃ c k : K, (c ≠ 0 ∨ k ≠ 0) ∧ ∀ e, detV (g e).1 (a.from (g e).2) (b.from (g e).2) = c + e * k) :
    ∃ s : K, 0 < s ∧ ∀ e, 0 < e → e < s → sideless m (g e).1 (g e).2 := by
  apply a_while m.faces (fun f e => _) fun f hf => ?_
  have side : ∀ a b : P, (∃ f ∈ m.faces, (a = m.corner f.1 ∧ b = m.corner f.2.1) ∨ (a = m.corner f.2.1 ∧ b = m.corner f.2.2) ∨ (a = m.corner f.2.2 ∧ b = m.corner f.1)) →
      ∃ s : K, 0 < s ∧ ∀ e, 0 < e → e < s → detV (g e).1 (a.from (g e).2) (b.from (g e).2) ≠ 0 := by
    intro a b i
    obtain ⟨c, k, n, l⟩ := h a b i
    obtain ⟨s, hs, z⟩ := leaves c k n
    exact ⟨s, hs, fun e h1 h2 => by rw [l]; exact z e h1 h2⟩
  exact two_whiles (side _ _ ⟨f, hf, .inl ⟨rfl, rfl⟩⟩) (two_whiles (side _ _ ⟨f, hf, .inr (.inl ⟨rfl, rfl⟩)⟩) (side _ _ ⟨f, hf, .inr (.inr ⟨rfl, rfl⟩)⟩))
theorem sideless_of {m : Mesh} {d p : V K} (s : sideless m d p) {a b : P}
    (i : ∃ f ∈ m.faces, (a = m.corner f.1 ∧ b = m.corner f.2.1) ∨ (a = m.corner f.2.1 ∧ b = m.corner f.2.2) ∨ (a = m.corner f.2.2 ∧ b = m.corner f.1)) :
    detV d (a.from p) (b.from p) ≠ 0 := by
  obtain ⟨f, hf, i⟩ := i
  rcases i with ⟨rfl, rfl⟩ | ⟨rfl, rfl⟩ | ⟨rfl, rfl⟩
  · exact (s f hf).1
  · exact (s f hf).2.1
  · exact (s f hf).2.2
/-- In a region that neither skin enters there is a ray that is fair for both meshes. -/
theorem both_fair (A B : Mesh) (R : V K → Prop) (o : Open R) (fa : ∀ p, R p → ¬ A.skin p) (fb : ∀ p, R p → ¬ B.skin p)
    {p d q e : V K} (hp : R p) (ha : A.fair d p) (hb : B.fair e q) : ∃ r c, R r ∧ A.fair c r ∧ B.fair c r := by
  -- First to a point from which `d` passes no side of `A` and `e` none of `B`, then to a direction between the two.
  have move : ∀ (v : V K) (a b : P) (c : K), detV v (a.from (p.plus c (q.plus (-1) p))) (b.from (p.plus c (q.plus (-1) p)))
      = detV v (a.from p) (b.from p) + c * (detV v (a.from q) (b.from q) - detV v (a.from p) (b.from p)) := by
    intro v a b c; simp only [detV, P.from, V.plus]; grind
  obtain ⟨s, hs, near⟩ := two_whiles (sideless_near A (fun c => (d, p.plus c (q.plus (-1) p))) fun a b i =>
      ⟨_, _, .inl (sideless_of (fair_sideless ha) i), fun c => move d a b c⟩)
    (two_whiles (sideless_near B (fun c => (e, p.plus c (q.plus (-1) p))) fun a b i =>
      ⟨_, _, by have := sideless_of (fair_sideless hb) i; grind, fun c => move e a b c⟩) (o.round p (q.plus (-1) p) hp))
  have is := half_way s hs
  obtain ⟨n1, n2, hr⟩ := near _ is.1 is.2
  generalize p.plus (s * (2 : K)⁻¹) (q.plus (-1) p) = r at *
  have turn : ∀ (a b : P) (c : K), detV (d.plus c e) (a.from r) (b.from r) = detV d (a.from r) (b.from r) + c * detV e (a.from r) (b.from r) := by
    intro a b c; simp only [detV, P.from, V.plus]; grind
  obtain ⟨t, ht, near⟩ := two_whiles (sideless_near A (fun c => (d.plus c e, r)) fun a b i => ⟨_, _, .inl (sideless_of n1 i), fun c => turn a b c⟩)
    (sideless_near B (fun c => (d.plus c e, r)) fun a b i => ⟨_, _, .inr (sideless_of n2 i), fun c => turn a b c⟩)
  have it := half_way t ht
  obtain ⟨k1, k2⟩ := near _ it.1 it.2
  exact ⟨r, _, hr, fair_free A _ r (fa r hr) k1, fair_free B _ r (fb r hr) k2⟩

/-! ## The first triangle on a ray -/
def Mesh.hits (m : Mesh) (f : Nat × Nat × Nat) (d p : V K) (s : K) : Prop :=
  onFace ((m.corner f.1).from ⟨0, 0, 0⟩) ((m.corner f.2.1).from ⟨0, 0, 0⟩) ((m.corner f.2.2).from ⟨0, 0, 0⟩) (p.plus s d)
/-- A triangle that is counted is met, ahead of the start. -/
theorem counted_hit (d p : V K) (a b c : P) (h : crosses d (a.from p) (b.from p) (c.from p) ≠ 0) :
    ∃ s : K, 0 ≤ s ∧ onFace (a.from ⟨0, 0, 0⟩) (b.from ⟨0, 0, 0⟩) (c.from ⟨0, 0, 0⟩) (p.plus s d) := by
  have cx : (detV d (a.from p) (b.from p) + detV d (b.from p) (c.from p) + detV d (c.from p) (a.from p)) * p.x + detV (a.from p) (b.from p) (c.from p) * d.x
      = detV d (b.from p) (c.from p) * a.x + detV d (c.from p) (a.from p) * b.x + detV d (a.from p) (b.from p) * c.x := by simp only [detV, P.from]; grind
  have cy : (detV d (a.from p) (b.from p) + detV d (b.from p) (c.from p) + detV d (c.from p) (a.from p)) * p.y + detV (a.from p) (b.from p) (c.from p) * d.y
      = detV d (b.from p) (c.from p) * a.y + detV d (c.from p) (a.from p) * b.y + detV d (a.from p) (b.from p) * c.y := by simp only [detV, P.from]; grind
  have cz : (detV d (a.from p) (b.from p) + detV d (b.from p) (c.from p) + detV d (c.from p) (a.from p)) * p.z + detV (a.from p) (b.from p) (c.from p) * d.z
      = detV d (b.from p) (c.from p) * a.z + detV d (c.from p) (a.from p) * b.z + detV d (a.from p) (b.from p) * c.z := by simp only [detV, P.from]; grind
  unfold crosses at h
  generalize detV d (a.from p) (b.from p) = q1 at *; generalize detV d (b.from p) (c.from p) = q2 at *; generalize detV d (c.from p) (a.from p) = q3 at *
  generalize detV (a.from p) (b.from p) (c.from p) = w at *
  have signs : (0 < q1 ∧ 0 < q2 ∧ 0 < q3 ∧ 0 < w) ∨ (q1 < 0 ∧ q2 < 0 ∧ q3 < 0 ∧ w < 0) := by
    by_cases k : 0 < q1 ∧ 0 < q2 ∧ 0 < q3 ∧ 0 < w
    · exact .inl k
    · rw [ite_eq_right k] at h
      by_cases k' : q1 < 0 ∧ q2 < 0 ∧ q3 < 0 ∧ w < 0
      · exact .inr k'
      · rw [ite_eq_right k'] at h; exact absurd rfl h
  have shares : ∃ v : K, v * (q1 + q2 + q3) = 1 ∧ 0 ≤ v * q1 ∧ 0 ≤ v * q2 ∧ 0 ≤ v * q3 ∧ 0 ≤ v * w := by
    refine ⟨(q1 + q2 + q3)⁻¹, Field.inv_mul_cancel (by grind), ?_⟩
    rcases signs with ⟨g1, g2, g3, g4⟩ | ⟨g1, g2, g3, g4⟩
    · have iv : 0 < (q1 + q2 + q3)⁻¹ := Field.IsOrdered.inv_pos_iff.2 (by grind)
      have := OrderedRing.mul_pos iv g1; have := OrderedRing.mul_pos iv g2; have := OrderedRing.mul_pos iv g3; have := OrderedRing.mul_pos iv g4
      exact ⟨by grind, by grind, by grind, by grind⟩
    · have iv : (q1 + q2 + q3)⁻¹ < 0 := Field.IsOrdered.inv_neg_iff.2 (by grind)
      generalize (q1 + q2 + q3)⁻¹ = v at *
      have := OrderedRing.mul_pos (show 0 < -v by grind) (show 0 < -q1 by grind); have := OrderedRing.mul_pos (show 0 < -v by grind) (show 0 < -q2 by grind)
      have := OrderedRing.mul_pos (show 0 < -v by grind) (show 0 < -q3 by grind); have := OrderedRing.mul_pos (show 0 < -v by grind) (show 0 < -w by grind)
      exact ⟨by grind, by grind, by grind, by grind⟩
  obtain ⟨v, h1, h2, h3, h4, h5⟩ := shares
  refine ⟨v * w, h5, v * q2, v * q3, v * q1, h3, h4, h2, by grind, ?_⟩
  simp only [P.from, V.plus]; congr 1 <;> grind
/-- A triangle that a fair ray meets is met at one place only, which the four products give. -/
theorem hit_at (d p : V K) (a b c : P) (f : fairFace d (a.from p) (b.from p) (c.from p)) (s : K)
    (h : onFace (a.from ⟨0, 0, 0⟩) (b.from ⟨0, 0, 0⟩) (c.from ⟨0, 0, 0⟩) (p.plus s d)) :
    detV d (a.from p) (b.from p) + detV d (b.from p) (c.from p) + detV d (c.from p) (a.from p) ≠ 0 ∧
      s * (detV d (a.from p) (b.from p) + detV d (b.from p) (c.from p) + detV d (c.from p) (a.from p)) = detV (a.from p) (b.from p) (c.from p) := by
  obtain ⟨x, y, z, _, _, _, h4, e⟩ := h
  obtain ⟨f1, _, _, _⟩ := f
  simp only [P.from, V.plus, V.mk.injEq] at e
  obtain ⟨e1, e2, e3⟩ := e
  have r1 : x * (a.x - p.x) + y * (b.x - p.x) + z * (c.x - p.x) = s * d.x := by grind
  have r2 : x * (a.y - p.y) + y * (b.y - p.y) + z * (c.y - p.y) = s * d.y := by grind
  have r3 : x * (a.z - p.z) + y * (b.z - p.z) + z * (c.z - p.z) = s * d.z := by grind
  clear e1 e2 e3
  simp only [detV, P.from] at *
  generalize (a.x : K) - p.x = a1 at *; generalize (a.y : K) - p.y = a2 at *; generalize (a.z : K) - p.z = a3 at *
  generalize (b.x : K) - p.x = b1 at *; generalize (b.y : K) - p.y = b2 at *; generalize (b.z : K) - p.z = b3 at *
  generalize (c.x : K) - p.x = c1 at *; generalize (c.y : K) - p.y = c2 at *; generalize (c.z : K) - p.z = c3 at *
  generalize d.x = d1 at *; generalize d.y = d2 at *; generalize d.z = d3 at *
  -- The products stand to each other as the shares do.
  have k1 : z * (d1*(b2*c3 - b3*c2) - d2*(b1*c3 - b3*c1) + d3*(b1*c2 - b2*c1)) = x * (d1*(a2*b3 - a3*b2) - d2*(a1*b3 - a3*b1) + d3*(a1*b2 - a2*b1)) := by grind
  have k2 : z * (d1*(c2*a3 - c3*a2) - d2*(c1*a3 - c3*a1) + d3*(c1*a2 - c2*a1)) = y * (d1*(a2*b3 - a3*b2) - d2*(a1*b3 - a3*b1) + d3*(a1*b2 - a2*b1)) := by grind
  have k3 : s * (d1*(a2*b3 - a3*b2) - d2*(a1*b3 - a3*b1) + d3*(a1*b2 - a2*b1)) = z * (a1*(b2*c3 - b3*c2) - a2*(b1*c3 - b3*c1) + a3*(b1*c2 - b2*c1)) := by grind
  constructor
  · intro o; exact f1 (by grind)
  · by_cases hz : z = 0
    · exfalso; exact f1 (by grind)
    · grind
theorem one_hit (d p : V K) (a b c : P) (f : fairFace d (a.from p) (b.from p) (c.from p)) (s t : K)
    (h : onFace (a.from ⟨0, 0, 0⟩) (b.from ⟨0, 0, 0⟩) (c.from ⟨0, 0, 0⟩) (p.plus s d))
    (g : onFace (a.from ⟨0, 0, 0⟩) (b.from ⟨0, 0, 0⟩) (c.from ⟨0, 0, 0⟩) (p.plus t d)) : s = t := by
  have hs := hit_at d p a b c f s h; have ht := hit_at d p a b c f t g
  generalize detV d (a.from p) (b.from p) + detV d (b.from p) (c.from p) + detV d (c.from p) (a.from p) = w at *
  generalize detV (a.from p) (b.from p) (c.from p) = u at *
  have := hs.1; grind
/-- Of things that each happen at one time at most, one that happens is the first. -/
theorem first_of {A : Type} (l : List A) (at' : A → K → Prop) (one : ∀ a ∈ l, ∀ s t, at' a s → at' a t → s = t) (some' : ∃ a ∈ l, ∃ s, at' a s) :
    ∃ a ∈ l, ∃ s, at' a s ∧ ∀ b ∈ l, ∀ t, at' b t → s ≤ t := by
  induction l with
  | nil => obtain ⟨a, h, _⟩ := some'; exact absurd h List.not_mem_nil
  | cons a l ih =>
    by_cases r : ∃ b ∈ l, ∃ s, at' b s
    · obtain ⟨b, hb, s, k, low⟩ := ih (fun b hb => one b (List.mem_cons_of_mem _ hb)) r
      by_cases q : ∃ t, at' a t ∧ t < s
      · obtain ⟨t, kt, lt⟩ := q
        refine ⟨a, List.mem_cons_self, t, kt, fun c hc u ku => ?_⟩
        rcases List.mem_cons.1 hc with rfl | hc
        · have := one c List.mem_cons_self t u kt ku; grind
        · have := low c hc u ku; grind
      · refine ⟨b, List.mem_cons_of_mem _ hb, s, k, fun c hc u ku => ?_⟩
        rcases List.mem_cons.1 hc with rfl | hc
        · exact Classical.byContradiction fun n => q ⟨u, ku, by grind⟩
        · exact low c hc u ku
    · obtain ⟨b, hb, s, k⟩ := some'
      rcases List.mem_cons.1 hb with rfl | hb
      · refine ⟨b, List.mem_cons_self, s, k, fun c hc u ku => ?_⟩
        rcases List.mem_cons.1 hc with rfl | hc
        · have := one c List.mem_cons_self s u k ku; grind
        · exact absurd ⟨c, hc, u, ku⟩ r
      · exact absurd ⟨b, hb, s, k⟩ r
/-- Up to a triangle, a fair ray stays fair and its count stays the same. -/
theorem counts_on (m : Mesh) (d p : V K) (f : m.fair d p) (t : K) (ht : 0 ≤ t) (free : ∀ s : K, 0 ≤ s → s ≤ t → ¬ m.skin (p.plus s d)) :
    m.fair d (p.plus t d) ∧ m.winds d (p.plus t d) = m.winds d p := by
  have turn : ∀ a b : P, detV d (a.from (p.plus t d)) (b.from (p.plus t d)) = detV d (a.from p) (b.from p) := by
    intro a b; simp only [detV, P.from, V.plus]; grind
  refine ⟨fair_free m d _ (free t ht (by grind)) fun g hg => ?_, ?_⟩
  · rw [turn, turn, turn]; exact fair_sideless f g hg
  · by_cases z : t = 0
    · subst z; congr 1; cases p; simp only [V.plus]; congr 1 <;> grind
    · exact winds_same m fun g hg => crosses_along d p t (by grind) _ _ _ fun s h1 h2 k => free s h1 h2 ⟨g, hg, k⟩

/-! ## Skins that keep their distance -/
/-- Around the skin of the one, as far as `d`, there is nothing of the other. -/
def clearOf (A B : Mesh) (d : K) : Prop := ∀ p : V K, A.skin p → ∀ x, dist x p < d * d → ¬ B.solid x
/-- No point is in both when the skin of neither is in the other. -/
theorem none_shared (A B : Mesh) (hA : A.closed = true) (hB : B.closed = true) (R : V K → Prop) (o : Open R)
    (fa : ∀ p, R p → ¬ A.skin p) (fb : ∀ p, R p → ¬ B.skin p) (ab : ∀ p : V K, A.skin p → ¬ B.solid p) (ba : ∀ p : V K, B.skin p → ¬ A.solid p)
    (v : V K) (hv : R v) (sa : A.solid v) (sb : B.solid v) : False := by
  obtain ⟨n, hn, na⟩ := solid_seen A hA R o fa hv sa
  obtain ⟨k, hk, kb⟩ := solid_seen B hB R o fb hv sb
  obtain ⟨p, d, hp, f1, _⟩ := na R o hv
  obtain ⟨q, e, _, f2, _⟩ := kb R o hv
  obtain ⟨r, c, hr, ga, gb⟩ := both_fair A B R o fa fb hp f1 f2
  have wa := seen_counts A hA R o fa hv hr na ga
  have wb := seen_counts B hB R o fb hv hr kb gb
  -- The first skin that a ray from there meets, of either part.
  let ahead : (Mesh × Nat × Nat × Nat) → K → Prop := fun g s => 0 ≤ s ∧ g.1.hits g.2 c r s
  have isIn : ∀ g ∈ A.faces.map (Prod.mk A) ++ B.faces.map (Prod.mk B), (g.1 = A ∧ g.2 ∈ A.faces) ∨ (g.1 = B ∧ g.2 ∈ B.faces) := by
    intro g hg
    rcases List.mem_append.1 hg with h | h <;> obtain ⟨f, hf, rfl⟩ := List.mem_map.1 h
    · exact .inl ⟨rfl, hf⟩
    · exact .inr ⟨rfl, hf⟩
  obtain ⟨g, hg, s, ⟨h0, hs⟩, low⟩ := first_of (A.faces.map (Prod.mk A) ++ B.faces.map (Prod.mk B)) ahead
    (fun g hg s t a b => by
      obtain ⟨m, f⟩ := g
      rcases isIn _ hg with ⟨h, hf⟩ | ⟨h, hf⟩ <;> simp only at h hf <;> subst h
      · exact one_hit c r _ _ _ (ga f hf) s t a.2 b.2
      · exact one_hit c r _ _ _ (gb f hf) s t a.2 b.2)
    (by
      obtain ⟨f, hf, x⟩ := some_crosses A c r (by omega)
      obtain ⟨s, hs, on⟩ := counted_hit c r _ _ _ x
      exact ⟨(A, f), List.mem_append.2 (.inl (List.mem_map.2 ⟨f, hf, rfl⟩)), s, hs, on⟩)
  have before : ∀ (M N : Mesh), M.closed = true → (∀ f ∈ M.faces, (M, f) ∈ A.faces.map (Prod.mk A) ++ B.faces.map (Prod.mk B)) →
      (∀ p : V K, N.skin p → ¬ M.solid p) → N.skin (r.plus s c) → M.fair c r → 0 < M.winds c r → False := by
    intro M N hM all nm on fair pos
    have free : ∀ t : K, 0 ≤ t → t ≤ s → ¬ M.skin (r.plus t c) := by
      intro t t0 ts ⟨f, hf, k⟩
      have := low (M, f) (all f hf) t ⟨t0, k⟩
      have e : t = s := by grind
      exact nm _ on (counted_solid M _ (.inl ⟨f, hf, by rw [← e]; exact k⟩))
    obtain ⟨h1, h2⟩ := counts_on M c r fair s h0 free
    exact nm _ on (counted_solid M _ (.inr ⟨c, h1, by rw [h2]; exact pos⟩))
  obtain ⟨m, f⟩ := g
  rcases isIn _ hg with ⟨h, hf⟩ | ⟨h, hf⟩ <;> simp only at h hf <;> subst h
  · exact before B m hB (fun f hf => List.mem_append.2 (.inr (List.mem_map.2 ⟨f, hf, rfl⟩))) ab ⟨f, hf, hs⟩ gb (by omega)
  · exact before A m hA (fun f hf => List.mem_append.2 (.inl (List.mem_map.2 ⟨f, hf, rfl⟩))) ba ⟨f, hf, hs⟩ ga (by omega)
theorem dist_sq (p c : V K) : dist p c = sq3 (true, true, true) (p.plus (-1) c) := by simp only [dist, sq3, V.plus, ite_true]; grind
/-- **From the skins to the parts**: closed parts are as far apart as the space that each skin keeps free of the other part. -/
theorem parts_apart (A B : Mesh) (hA : A.closed = true) (hB : B.closed = true) (d : K) (hd : 0 < d) (ab : clearOf A B d) (ba : clearOf B A d) :
    Apart d (A.solid : V K → Prop) B.solid := by
  intro v w sv sw
  refine Classical.byContradiction fun no => ?_
  have dd := OrderedRing.mul_pos hd hd
  have o := open_round (true, true, true) v (d * d)
  have fb : ∀ p, sq3 (true, true, true) (p.plus (-1) v) < d * d → ¬ B.skin p := fun p hp k => ba p k v (by rw [dist_comm, dist_sq]; exact hp) sv
  have hw : sq3 (true, true, true) (w.plus (-1) v) < d * d := by rw [← dist_sq, dist_comm]; grind
  have hv : sq3 (true, true, true) (v.plus (-1) v) < d * d := by rw [← dist_sq, dist_self]; exact dd
  obtain ⟨n, hn, s⟩ := solid_seen B hB _ o fb hw sw
  obtain ⟨q, e, hq, f, c⟩ := s _ o hw
  have sb : B.solid v := full B hB _ o fb q e hq f (by omega) v hv
  have fa : ∀ p, sq3 (true, true, true) (p.plus (-1) v) < d * d → ¬ A.skin p := fun p hp k => ab p k v (by rw [dist_comm, dist_sq]; exact hp) sb
  exact none_shared A B hA hB _ o fa fb (fun p k => ab p k p (by rw [dist_self]; exact dd)) (fun p k => ba p k p (by rw [dist_self]; exact dd)) v hv sv sb
end Geo
#print axioms Geo.seen_all
#print axioms Geo.seen_spreads
#print axioms Geo.seen_counts
#print axioms Geo.solid_seen
#print axioms Geo.fair_sideless
#print axioms Geo.sideless_near
#print axioms Geo.sideless_of
#print axioms Geo.both_fair
#print axioms Geo.counted_hit
#print axioms Geo.hit_at
#print axioms Geo.one_hit
#print axioms Geo.first_of
#print axioms Geo.counts_on
#print axioms Geo.none_shared
#print axioms Geo.dist_sq
#print axioms Geo.parts_apart
