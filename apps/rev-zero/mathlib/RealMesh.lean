import Mathlib.MeasureTheory.Constructions.Pi
import Mathlib.MeasureTheory.Measure.Lebesgue.EqHaar
import Mathlib.MeasureTheory.Integral.IntervalIntegral.FundThmCalculus
import Mathlib.Analysis.SpecialFunctions.Integrals.Basic
import Mathlib.MeasureTheory.Group.Integral
import RealVolume
import Mesh
/-! What the checker adds up over the triangles of a mesh is a true volume: every point counted as often as a ray leaves it. -/
namespace Geo
open MeasureTheory Set

/-! ## The corner of a cube -/
/-- The points with all axes above zero that add up to less than `t`. -/
def corner (n : Nat) (t : ℝ) : Set (Fin n → ℝ) := {x | (∀ i, 0 < x i) ∧ ∑ i, x i < t}
theorem corner_open (n : Nat) (t : ℝ) : IsOpen (corner n t) := by
  have : corner n t = (⋂ i, {x | 0 < x i}) ∩ {x | ∑ i, x i < t} := by ext x; simp [corner]
  rw [this]
  exact (isOpen_iInter_of_finite fun i => isOpen_lt continuous_const (continuous_apply i)).inter (isOpen_lt (by fun_prop) continuous_const)
theorem corner_volume (n : Nat) : ∀ t : ℝ, 0 < t → MeasureTheory.volume (corner n t) = ENNReal.ofReal (t ^ n / n.factorial) := by
  induction n with
  | zero =>
    intro t ht
    have : corner 0 t = univ := by ext x; simp [corner, ht]
    rw [this, MeasureTheory.volume_pi, Measure.pi_of_empty]; simp
  | succ n ih =>
    intro t ht
    have mp := (volume_preserving_piFinSuccAbove (fun _ : Fin (n + 1) => ℝ) 0).symm
    rw [← mp.measure_preimage_equiv, Measure.volume_eq_prod, Measure.prod_apply (mp.measurable (corner_open _ _).measurableSet)]
    have each : ∀ s : ℝ, MeasureTheory.volume (Prod.mk s ⁻¹' ((MeasurableEquiv.piFinSuccAbove (fun _ : Fin (n + 1) => ℝ) 0).symm ⁻¹' corner (n + 1) t)) =
        (Ioo 0 t).indicator (fun s => ENNReal.ofReal ((t - s) ^ n / n.factorial)) s := by
      intro s
      have e : Prod.mk s ⁻¹' ((MeasurableEquiv.piFinSuccAbove (fun _ : Fin (n + 1) => ℝ) 0).symm ⁻¹' corner (n + 1) t) = {x | 0 < s ∧ x ∈ corner n (t - s)} := by
        ext x
        simp only [mem_preimage, corner, mem_ofPred_eq, MeasurableEquiv.piFinSuccAbove_symm_apply, Fin.forall_fin_succ, Fin.sum_univ_succ, Fin.insertNthEquiv_zero, Fin.consEquiv_apply, Fin.cons_zero, Fin.cons_succ, and_assoc]
        constructor <;> rintro ⟨a, b, c⟩ <;> exact ⟨a, b, by linarith⟩
      rw [e]
      by_cases h : s ∈ Ioo 0 t
      · rw [indicator_of_mem h, ← ih _ (sub_pos.2 h.2)]; congr 1; ext x; simp [h.1]
      · rw [indicator_of_notMem h]
        have : {x | 0 < s ∧ x ∈ corner n (t - s)} = ∅ := by
          ext x; simp only [mem_ofPred_eq, mem_empty_iff_false, iff_false]
          rintro ⟨a, b, c⟩
          have := Finset.sum_nonneg fun i (_ : i ∈ Finset.univ) => (b i).le
          exact h ⟨a, by linarith⟩
        rw [this, measure_empty]
    simp_rw [each]
    rw [lintegral_indicator measurableSet_Ioo, ← ofReal_integral_eq_lintegral_ofReal]
    · congr 1
      rw [← integral_Ioc_eq_integral_Ioo, ← intervalIntegral.integral_of_le ht.le]
      have := intervalIntegral.integral_comp_sub_left (fun s : ℝ => s ^ n / n.factorial) (a := 0) (b := t) t
      rw [this]; simp only [sub_self, sub_zero, intervalIntegral.integral_div, integral_pow]
      rw [Nat.factorial_succ]; push_cast; field_simp; simp
    · exact (Continuous.integrableOn_Icc (by fun_prop)).mono_set Ioo_subset_Icc_self
    · refine (ae_restrict_iff' measurableSet_Ioo).2 (Filter.Eventually.of_forall fun s hs => ?_)
      have := sub_pos.2 hs.2; positivity

/-! ## One triangle -/
/-- The count of one triangle along the ray from `q` that leads straight away from the origin. -/
noncomputable def outward (a b c q : V ℝ) : Int :=
  crosses q ⟨a.x - q.x, a.y - q.y, a.z - q.z⟩ ⟨b.x - q.x, b.y - q.y, b.z - q.z⟩ ⟨c.x - q.x, c.y - q.y, c.z - q.z⟩
/-- One with the sign of `d`. -/
noncomputable def unit (d : ℝ) : Int := open Classical in if 0 < d then 1 else if d < 0 then -1 else 0
/-- The corner that a triangle makes with the origin. -/
def Within (a b c q : V ℝ) : Prop :=
  ∃ x ∈ corner 3 1, q = ⟨x 0 * a.x + x 1 * b.x + x 2 * c.x, x 0 * a.y + x 1 * b.y + x 2 * c.y, x 0 * a.z + x 1 * b.z + x 2 * c.z⟩
/-- Just within that corner the count is one, with the sign of the triangle's turn. Elsewhere it is nothing. -/
theorem outward_within (a b c q : V ℝ) : (Within a b c q → outward a b c q = unit (detV a b c)) ∧ (¬ Within a b c q → outward a b c q = 0) := by
  have e1 : detV q ⟨a.x - q.x, a.y - q.y, a.z - q.z⟩ ⟨b.x - q.x, b.y - q.y, b.z - q.z⟩ = detV q a b := by simp only [detV]; ring
  have e2 : detV q ⟨b.x - q.x, b.y - q.y, b.z - q.z⟩ ⟨c.x - q.x, c.y - q.y, c.z - q.z⟩ = detV q b c := by simp only [detV]; ring
  have e3 : detV q ⟨c.x - q.x, c.y - q.y, c.z - q.z⟩ ⟨a.x - q.x, a.y - q.y, a.z - q.z⟩ = detV q c a := by simp only [detV]; ring
  have e4 : detV ⟨a.x - q.x, a.y - q.y, a.z - q.z⟩ ⟨b.x - q.x, b.y - q.y, b.z - q.z⟩ ⟨c.x - q.x, c.y - q.y, c.z - q.z⟩ = detV a b c - (detV q b c + detV q c a + detV q a b) := by
    simp only [detV]; ring
  unfold outward crosses; rw [e1, e2, e3, e4]; clear e1 e2 e3 e4
  constructor
  · rintro ⟨x, ⟨pos, less⟩, rfl⟩
    have p0 := pos 0; have p1 := pos 1; have p2 := pos 2
    rw [Fin.sum_univ_three] at less
    have s1 : detV ⟨x 0 * a.x + x 1 * b.x + x 2 * c.x, x 0 * a.y + x 1 * b.y + x 2 * c.y, x 0 * a.z + x 1 * b.z + x 2 * c.z⟩ b c = x 0 * detV a b c := by simp only [detV]; ring
    have s2 : detV ⟨x 0 * a.x + x 1 * b.x + x 2 * c.x, x 0 * a.y + x 1 * b.y + x 2 * c.y, x 0 * a.z + x 1 * b.z + x 2 * c.z⟩ c a = x 1 * detV a b c := by simp only [detV]; ring
    have s3 : detV ⟨x 0 * a.x + x 1 * b.x + x 2 * c.x, x 0 * a.y + x 1 * b.y + x 2 * c.y, x 0 * a.z + x 1 * b.z + x 2 * c.z⟩ a b = x 2 * detV a b c := by simp only [detV]; ring
    rw [s1, s2, s3, show detV a b c - (x 0 * detV a b c + x 1 * detV a b c + x 2 * detV a b c) = (1 - (x 0 + x 1 + x 2)) * detV a b c by ring]
    have p3 : 0 < 1 - (x 0 + x 1 + x 2) := by linarith
    have neg : ∀ k : ℝ, 0 < k → (k * detV a b c < 0 ↔ detV a b c < 0) := fun k hk => ⟨fun h => by by_contra n; exact absurd (mul_nonneg hk.le (not_lt.1 n)) (not_le.2 h), fun h => mul_neg_of_pos_of_neg hk h⟩
    simp only [mul_pos_iff_of_pos_left, neg _ p0, neg _ p1, neg _ p2, neg _ p3, p0, p1, p2, p3, and_self, unit]
  · intro h
    have back : detV a b c ≠ 0 → 0 < detV q b c / detV a b c → 0 < detV q c a / detV a b c → 0 < detV q a b / detV a b c →
        0 < (detV a b c - (detV q b c + detV q c a + detV q a b)) / detV a b c → False := by
      intro n h1 h2 h3 h4
      refine h ⟨![detV q b c / detV a b c, detV q c a / detV a b c, detV q a b / detV a b c], ⟨fun i => ?_, ?_⟩, ?_⟩
      · fin_cases i <;> [exact h1; exact h2; exact h3]
      · rw [sub_div, div_self n, add_div, add_div] at h4
        rw [Fin.sum_univ_three]; show _ / _ + _ / _ + _ / _ < _; linarith
      · obtain ⟨x, y, z⟩ := q
        have : ∀ s1 s2 s3 u v w y : ℝ, y * detV a b c = s1 * u + s2 * v + s3 * w → y = s1 / detV a b c * u + s2 / detV a b c * v + s3 / detV a b c * w := by
          intro s1 s2 s3 u v w y e; field_simp; linarith
        simp only [Matrix.cons_val_zero, Matrix.cons_val_one, Matrix.cons_val, V.mk.injEq]
        refine ⟨this _ _ _ _ _ _ _ ?_, this _ _ _ _ _ _ _ ?_, this _ _ _ _ _ _ _ ?_⟩ <;> simp only [detV] <;> ring
    rw [ite_eq_right, ite_eq_right]
    · rintro ⟨h3, h1, h2, h4⟩
      have n : detV a b c < 0 := by linarith
      exact back n.ne (div_pos_of_neg_of_neg h1 n) (div_pos_of_neg_of_neg h2 n) (div_pos_of_neg_of_neg h3 n) (div_pos_of_neg_of_neg h4 n)
    · rintro ⟨h3, h1, h2, h4⟩
      have n : 0 < detV a b c := by linarith
      exact back n.ne' (div_pos h1 n) (div_pos h2 n) (div_pos h3 n) (div_pos h4 n)
/-- A sum of three arrows. -/
def mix (a b c : V ℝ) : (Fin 3 → ℝ) →ₗ[ℝ] (Fin 3 → ℝ) := Matrix.toLin' !![a.x, b.x, c.x; a.y, b.y, c.y; a.z, b.z, c.z]
theorem mix_apply (a b c : V ℝ) (x : Fin 3 → ℝ) : pt (mix a b c x) = ⟨x 0 * a.x + x 1 * b.x + x 2 * c.x, x 0 * a.y + x 1 * b.y + x 2 * c.y, x 0 * a.z + x 1 * b.z + x 2 * c.z⟩ := by
  simp [pt, mix, Matrix.toLin'_apply, Matrix.mulVec, dotProduct, Fin.sum_univ_three, mul_comm]
theorem mix_det (a b c : V ℝ) : LinearMap.det (mix a b c) = detV a b c := by
  rw [mix, LinearMap.det_toLin', Matrix.det_fin_three]; simp [detV]; ring
theorem pt_injective : Function.Injective pt := by
  intro x y h; simp only [pt, V.mk.injEq] at h; ext i; fin_cases i <;> [exact h.1; exact h.2.1; exact h.2.2]
/-- **One triangle's share**: added up over space, its count is a sixth of the determinant, with its sign. -/
theorem triangle_share (a b c : V ℝ) : Integrable (fun q : Fin 3 → ℝ => (outward a b c (pt q) : ℝ)) ∧ ∫ q : Fin 3 → ℝ, (outward a b c (pt q) : ℝ) = detV a b c / 6 := by
  classical
  have fn : (fun q : Fin 3 → ℝ => (outward a b c (pt q) : ℝ)) = (mix a b c '' corner 3 1).indicator fun _ => (unit (detV a b c) : ℝ) := by
    funext q
    by_cases h : q ∈ mix a b c '' corner 3 1
    · rw [indicator_of_mem h, (outward_within a b c (pt q)).1]
      obtain ⟨x, hx, rfl⟩ := h; exact ⟨x, hx, mix_apply a b c x⟩
    · rw [indicator_of_notMem h, (outward_within a b c (pt q)).2, Int.cast_zero]
      rintro ⟨x, hx, e⟩; exact h ⟨x, hx, pt_injective ((mix_apply a b c x).trans e.symm)⟩
  have size : MeasureTheory.volume (mix a b c '' corner 3 1) = ENNReal.ofReal (|detV a b c| / 6) := by
    rw [Measure.addHaar_image_linearMap, mix_det, corner_volume 3 1 zero_lt_one, ← ENNReal.ofReal_mul (abs_nonneg _)]; congr 1; simp [Nat.factorial]; ring
  rw [fn]
  by_cases z : detV a b c = 0
  · simp [unit, z]
  · have ms : MeasurableSet (mix a b c '' corner 3 1) := by
      have u : IsUnit (LinearMap.det (mix a b c)) := by rw [mix_det]; exact isUnit_iff_ne_zero.2 z
      have o := (LinearEquiv.ofIsUnitDet (f := mix a b c) (v := Pi.basisFun ℝ (Fin 3)) (v' := Pi.basisFun ℝ (Fin 3)) (by rw [LinearMap.det_toMatrix]; exact u)).toContinuousLinearEquiv.toHomeomorph.isOpenMap _ (corner_open 3 1)
      exact o.measurableSet
    refine ⟨(integrable_indicator_iff ms).2 (integrableOn_const (by rw [size]; exact ENNReal.ofReal_ne_top)), ?_⟩
    rw [integral_indicator_const _ ms, Measure.real, size, ENNReal.toReal_ofReal (by positivity), smul_eq_mul]
    rcases lt_or_gt_of_ne z with h | h
    · simp [unit, not_lt.2 h.le, h, abs_of_neg h]; ring
    · simp [unit, h, abs_of_pos h]

/-! ## The whole mesh -/
/-- A corner as seen from another. -/
def P.seen (a o : P) : V ℝ := ⟨a.x - o.x, a.y - o.y, a.z - o.z⟩
/-- From `o` through `p` and on. -/
def away (o : P) (p : V ℝ) : V ℝ := ⟨p.x - o.x, p.y - o.y, p.z - o.z⟩
theorem crosses_away (o a b c : P) (p : V ℝ) : crosses (away o p) (a.from p) (b.from p) (c.from p) = outward (a.seen o) (b.seen o) (c.seen o) (away o p) := by
  have : ∀ a : P, a.from p = ⟨(a.seen o).x - (away o p).x, (a.seen o).y - (away o p).y, (a.seen o).z - (away o p).z⟩ := by
    intro a; simp only [P.seen, away, sub_sub_sub_cancel_right]; rfl
  rw [this a, this b, this c]; rfl
/-- **The count of a mesh adds up to its volume.** Take from every point of space the ray that leads straight away from `o`, and add up how often it
leaves the mesh less how often it enters. That is a sixth of what `Mesh.volume6` adds up from `o`, of any mesh, closed or not. -/
theorem winds_share (m : Mesh) (o : P) : Integrable (fun p : Fin 3 → ℝ => (m.winds (away o (pt p)) (pt p) : ℝ)) ∧
    ∫ p : Fin 3 → ℝ, (m.winds (away o (pt p)) (pt p) : ℝ) = (m.volume6 o : ℝ) / 6 := by
  unfold Mesh.winds Mesh.volume6
  induction m.faces with
  | nil => simp [sumOf]
  | cons f l ih =>
    simp only [sumOf, Int.cast_add]
    generalize m.corner f.1 = a; generalize m.corner f.2.1 = b; generalize m.corner f.2.2 = c
    let o' : Fin 3 → ℝ := ![o.x, o.y, o.z]
    have t := triangle_share (a.seen o) (b.seen o) (c.seen o)
    have e : (fun p : Fin 3 → ℝ => (crosses (away o (pt p)) (a.from (pt p)) (b.from (pt p)) (c.from (pt p)) : ℝ)) =
        fun p => (fun q : Fin 3 → ℝ => (outward (a.seen o) (b.seen o) (c.seen o) (pt q) : ℝ)) (p - o') := by
      funext p; rw [crosses_away]; rfl
    have i1 : Integrable (fun p : Fin 3 → ℝ => (crosses (away o (pt p)) (a.from (pt p)) (b.from (pt p)) (c.from (pt p)) : ℝ)) := by
      rw [e]; exact Integrable.comp_sub_right t.1 o'
    refine ⟨i1.add ih.1, ?_⟩
    have i2 := integral_sub_right_eq_self (μ := MeasureTheory.volume) (fun q : Fin 3 → ℝ => (outward (a.seen o) (b.seen o) (c.seen o) (pt q) : ℝ)) o'
    rw [t.2, ← e] at i2
    rw [integral_add i1 ih.1, ih.2, i2, add_div]
    congr 2
    simp only [detV, det, P.sub, P.seen]; push_cast; ring
/-- Of a closed mesh it is the same number from wherever the rays come. -/
theorem winds_volume (m : Mesh) (h : m.closed = true) (o : P) : ∫ p : Fin 3 → ℝ, (m.winds (away o (pt p)) (pt p) : ℝ) = (m.volume6 ⟨0, 0, 0⟩ : ℝ) / 6 := by
  rw [(winds_share m o).2, volume_anywhere m h o]
/-- **A known answer**: the corner of a cube of ten ticks, as a mesh. It is closed, and holds a thousand sixths of a cubic tick. -/
theorem corner_mesh : let m : Mesh := ⟨#[⟨0, 0, 0⟩, ⟨10, 0, 0⟩, ⟨0, 10, 0⟩, ⟨0, 0, 10⟩], [(0, 2, 1), (0, 1, 3), (0, 3, 2), (1, 2, 3)]⟩
    m.closed = true ∧ ∀ o : P, ∫ p : Fin 3 → ℝ, (m.winds (away o (pt p)) (pt p) : ℝ) = 1000 / 6 := by
  intro m
  have h : m.closed = true := by decide
  refine ⟨h, fun o => ?_⟩
  rw [winds_volume m h o, show m.volume6 ⟨0, 0, 0⟩ = 1000 by decide]; norm_num
end Geo

#print axioms Geo.corner_open
#print axioms Geo.corner_volume
#print axioms Geo.outward_within
#print axioms Geo.mix_apply
#print axioms Geo.mix_det
#print axioms Geo.pt_injective
#print axioms Geo.triangle_share
#print axioms Geo.crosses_away
#print axioms Geo.winds_share
#print axioms Geo.winds_volume
#print axioms Geo.corner_mesh
