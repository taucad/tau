import Mathlib.Analysis.InnerProductSpace.PiL2
import Mathlib.Analysis.Convex.Topology
import Mathlib.Topology.MetricSpace.HausdorffDistance
import RealNumbers
/-! In real space, the distance of the base is the ordinary one, and `Represents` gives what it was first
meant to say: surfaces within `e` of one another, and the same side beyond that. -/
namespace Geo
open Metric

abbrev E3 := EuclideanSpace ℝ (Fin 3)
def ofE (x : E3) : V ℝ := ⟨x 0, x 1, x 2⟩
noncomputable def toE (v : V ℝ) : E3 := !₂[v.x, v.y, v.z]
theorem ofE_toE (v : V ℝ) : ofE (toE v) = v := by simp [ofE, toE]
/-- The square the base computes is the square of the ordinary distance. -/
theorem dist_real (x y : E3) : dist (ofE x) (ofE y) = Dist.dist x y ^ 2 := by
  rw [EuclideanSpace.dist_eq, Real.sq_sqrt (Finset.sum_nonneg fun i _ => sq_nonneg _)]
  simp only [Fin.sum_univ_three, Real.dist_eq, sq_abs, dist, ofE]; ring
theorem near_real {x y : E3} {r : ℝ} (h : 0 ≤ r) : dist (ofE x) (ofE y) ≤ r*r ↔ Dist.dist x y ≤ r := by
  rw [dist_real, ← pow_two]; exact pow_le_pow_iff_left₀ _root_.dist_nonneg h two_ne_zero
theorem nearer_real {x y : E3} {r : ℝ} (h : 0 ≤ r) : dist (ofE x) (ofE y) < r*r ↔ Dist.dist x y < r := by
  rw [dist_real, ← pow_two]; exact pow_lt_pow_iff_left₀ _root_.dist_nonneg h two_ne_zero
def setOf' (S : V ℝ → Prop) : Set E3 := {x | S (ofE x)}
/-- The skin of the base is the boundary of topology. -/
theorem skin_real (S : V ℝ → Prop) (x : E3) : Skin S (ofE x) ↔ x ∈ frontier (setOf' S) := by
  rw [frontier_eq_closure_inter_closure, Set.mem_inter_iff, Metric.mem_closure_iff, Metric.mem_closure_iff]
  have go : ∀ P : V ℝ → Prop, (∀ r : ℝ, 0 < r → ∃ w, P w ∧ dist (ofE x) w < r*r) ↔ ∀ ε > 0, ∃ y ∈ {y : E3 | P (ofE y)}, Dist.dist x y < ε := by
    intro P; constructor
    · intro h r hr; obtain ⟨w, a, d⟩ := h r hr
      exact ⟨toE w, by simpa [ofE_toE] using a, (nearer_real hr.le).1 (by rw [ofE_toE]; exact d)⟩
    · intro h r hr; obtain ⟨y, a, d⟩ := h r hr; exact ⟨ofE y, a, (nearer_real hr.le).2 d⟩
  have a := go S; have b := go fun v => ¬ S v
  constructor
  · intro h; exact ⟨a.1 fun r hr => (h r hr).1, b.1 fun r hr => (h r hr).2⟩
  · intro ⟨h, h'⟩ r hr; exact ⟨a.2 h r hr, b.2 h' r hr⟩
/-- A ball that holds a point in and a point out holds a point of the boundary. -/
theorem ball_meets (A : Set E3) (x : E3) (r : ℝ) (a b : E3) (ha : a ∈ closedBall x r) (hb : b ∈ closedBall x r) (h1 : a ∈ A) (h2 : b ∉ A) :
    ∃ y ∈ closedBall x r, y ∈ frontier A := by
  have c : IsPreconnected (closedBall x r) := (convex_closedBall x r).isPreconnected
  by_contra no
  have side : ∀ y ∈ closedBall x r, y ∈ interior A ∨ y ∈ (closure A)ᶜ := by
    intro y hy
    by_cases q : y ∈ closure A
    · exact .inl (by_contra fun i => no ⟨y, hy, q, i⟩)
    · exact .inr q
  obtain ⟨y, _, i, o⟩ := c (interior A) (closure A)ᶜ isOpen_interior isClosed_closure.isOpen_compl side
    ⟨a, ha, (side a ha).resolve_right fun q => q (subset_closure h1)⟩ ⟨b, hb, (side b hb).resolve_left fun q => h2 (interior_subset q)⟩
  exact o (subset_closure (interior_subset i))
theorem skin_near (M S : V ℝ → Prop) (e : ℝ) (h : Represents M S e) (v : V ℝ) (k : Skin M v) : ∃ w, Skin S w ∧ dist v w ≤ e*e := by
  have e0 : (0:ℝ) ≤ e := h.room
  let x := toE v
  have ex : ofE x = v := ofE_toE v
  have each : ∀ r : ℝ, 0 < r → ∃ y ∈ closedBall x (e + r), y ∈ frontier (setOf' S) := by
    intro r hr
    obtain ⟨⟨m, hm, d1⟩, m', hm', d2⟩ := k r hr
    obtain ⟨s, hs, d3⟩ := h.filled m hm; obtain ⟨s', hs', d4⟩ := h.empty m' hm'
    have go : ∀ m s : V ℝ, dist v m < r*r → dist m s ≤ e*e → toE s ∈ closedBall x (e + r) := by
      intro m s a b
      rw [mem_closedBall, _root_.dist_comm]
      have := dist_step hr.le e0 a.le b
      exact (near_real (by linarith)).1 (by rw [ex, ofE_toE, add_comm e r]; exact this)
    exact ball_meets _ x _ _ _ (go m s d1 d3) (go m' s' d2 d4) (by simpa [setOf', ofE_toE] using hs) (by simpa [setOf', ofE_toE] using hs')
  obtain ⟨y0, _, f0⟩ := each 1 _root_.one_pos
  obtain ⟨y, hy, d⟩ := (isClosed_frontier (s := setOf' S)).exists_infDist_eq_dist ⟨y0, f0⟩ x
  refine ⟨ofE y, (skin_real S y).2 hy, ?_⟩
  rw [← ex]; refine (near_real e0).2 ?_
  rw [← d]; refine le_of_forall_pos_le_add fun r hr => ?_
  obtain ⟨z, hz, f⟩ := each r hr
  rw [mem_closedBall, _root_.dist_comm] at hz
  exact (infDist_le_dist_of_mem f).trans hz
/-- **`Represents` is the stronger of the two wordings.** The other way it fails: `skins_not_enough`. -/
theorem represents_skins (M S : V ℝ → Prop) (e : ℝ) (h : Represents M S e) : SkinsNear M S e where
  there := skin_near M S e h
  back := skin_near S M e h.symm
  beyond := by
    have e0 : (0:ℝ) ≤ e := h.room
    intro v far
    let x := toE v
    have ex : ofE x = v := ofE_toE v
    have none : ∀ y ∈ closedBall x e, y ∉ frontier (setOf' S) := by
      intro y hy f
      have := far _ ((skin_real S y).2 f)
      rw [mem_closedBall, _root_.dist_comm] at hy
      rw [← ex] at this; exact absurd ((near_real e0).2 hy) (not_le.2 this)
    have mem : ∀ w : V ℝ, dist v w ≤ e*e → toE w ∈ closedBall x e := by
      intro w d; rw [mem_closedBall, _root_.dist_comm]; exact (near_real e0).1 (by rw [ex, ofE_toE]; exact d)
    have self : x ∈ closedBall x e := mem_closedBall_self e0
    constructor
    · intro hm; by_contra hs
      obtain ⟨w, a, d⟩ := h.filled v hm
      obtain ⟨y, hy, f⟩ := ball_meets (setOf' S) x e _ _ (mem w d) self (by simpa [setOf', ofE_toE] using a) (by simpa [setOf', ex] using hs)
      exact none y hy f
    · intro hs; by_contra hm
      obtain ⟨w, a, d⟩ := h.empty v hm
      obtain ⟨y, hy, f⟩ := ball_meets (setOf' S) x e _ _ self (mem w d) (by simpa [setOf', ex] using hs) (by simpa [setOf', ofE_toE] using a)
      exact none y hy f
end Geo

#print axioms Geo.ofE_toE
#print axioms Geo.dist_real
#print axioms Geo.near_real
#print axioms Geo.nearer_real
#print axioms Geo.skin_real
#print axioms Geo.ball_meets
#print axioms Geo.skin_near
#print axioms Geo.represents_skins
