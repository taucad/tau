import Mathlib.LinearAlgebra.Matrix.SchurComplement
import Mathlib.Analysis.Calculus.ParametricIntegral
import Mathlib.MeasureTheory.Integral.Prod
import RealArea
/-! A face that is a graph over the plane across a direction `u`: how much larger it is than its shadow. -/
set_option linter.unusedSectionVars false
namespace Geo
open MeasureTheory Module Metric Set Filter
open scoped NNReal ENNReal Topology

variable {V : Type*} [NormedAddCommGroup V] [InnerProductSpace ℝ V] [FiniteDimensional ℝ V] [MeasurableSpace V] [BorelSpace V]

/-- The directions across `u`. -/
noncomputable abbrev Across (u : V) : Submodule ℝ V := (ℝ ∙ u)ᗮ
theorem across_inner {u : V} (w : Across u) : inner ℝ u (w : V) = 0 := Submodule.mem_orthogonal_singleton_iff_inner_right.1 w.2
theorem across_rank {u : V} (hu : ‖u‖ = 1) {n : ℕ} (hn : finrank ℝ V = n + 1) : finrank ℝ (Across u) = n := by
  have h := (ℝ ∙ u).finrank_add_finrank_orthogonal
  rw [finrank_span_singleton (by rintro rfl; simp at hu), hn] at h; change finrank ℝ (ℝ ∙ u)ᗮ = n; omega

/-- A slope `a` across `u` lifts a flat step to one on the face. -/
noncomputable def lift (u : V) (a : Across u →L[ℝ] ℝ) : Across u →L[ℝ] V := (Across u).subtypeL + a.smulRight u
theorem lift_injective {u : V} (hu : ‖u‖ = 1) (a : Across u →L[ℝ] ℝ) : Function.Injective (lift u a) := by
  rw [injective_iff_map_eq_zero]
  intro w h
  have e : (w : V) + a w • u = 0 := h
  have : inner ℝ u ((w : V) + a w • u) = 0 := by rw [e, inner_zero_right]
  rw [inner_add_right, across_inner, inner_smul_right, real_inner_self_eq_norm_sq, hu] at this
  have z : a w = 0 := by simpa using this
  rw [z, zero_smul, add_zero] at e; exact_mod_cast e
/-- The slope of the face is to its slope along `u` as the face is to its shadow. -/
theorem lift_stretch {u : V} (hu : ‖u‖ = 1) (g : V →L[ℝ] ℝ) (h : 0 < g u) :
    (lift u (-(g u)⁻¹ • g.comp (Across u).subtypeL) : Across u →ₗ[ℝ] V).normDet = ‖g‖ / g u := by
  set a : Across u →L[ℝ] ℝ := -(g u)⁻¹ • g.comp (Across u).subtypeL with ha
  let b := stdOrthonormalBasis ℝ (Across u)
  have gram : (Matrix.gram ℝ fun i => (lift u a : Across u →ₗ[ℝ] V) (b i)) = 1 + Matrix.replicateCol Unit (fun i => a (b i)) * Matrix.replicateRow Unit (fun i => a (b i)) := by
    ext i j
    have o : inner ℝ (b i : V) (b j : V) = if i = j then (1:ℝ) else 0 := by have := b.inner_eq_ite i j; exact_mod_cast this
    simp only [Matrix.gram_apply, lift, ContinuousLinearMap.coe_coe, add_apply, ContinuousLinearMap.smulRight_apply,
      Submodule.subtypeL_apply, inner_add_left, inner_add_right, inner_smul_left, inner_smul_right, across_inner, real_inner_comm u, o,
      real_inner_self_eq_norm_sq, hu, Matrix.add_apply, Matrix.one_apply, Matrix.mul_apply, Matrix.replicateCol_apply, Matrix.replicateRow_apply]
    simp [mul_comm]
  have sq := LinearMap.normDet_sq_eq_det_gram (lift u a : Across u →ₗ[ℝ] V) b
  rw [gram, Matrix.det_one_add_replicateCol_mul_replicateRow] at sq
  have sq : (lift u a : Across u →ₗ[ℝ] V).normDet ^ 2 = 1 + ∑ i, a (b i) * a (b i) := by simpa [dotProduct] using sq
  let G := (InnerProductSpace.toDual ℝ V).symm g
  have hG : ∀ v, g v = inner ℝ G v := fun v => (InnerProductSpace.toDual_symm_apply (y := g)).symm
  have nG : ‖g‖ = ‖G‖ := by simp [G]
  let p := (Across u).orthogonalProjectionOnto G
  have split : ‖G‖ ^ 2 = ∑ i, g (b i) * g (b i) + g u ^ 2 := by
    have e : G = (p : V) + inner ℝ u G • u := by
      have := (ℝ ∙ u).starProjection_add_starProjection_orthogonal G
      rw [Submodule.starProjection_unit_singleton ℝ hu] at this
      rw [add_comm]; exact this.symm
    have n1 : ‖G‖ ^ 2 = ‖p‖ ^ 2 + (inner ℝ u G) ^ 2 := by
      conv_lhs => rw [e]
      rw [@norm_add_sq_real, inner_smul_right, real_inner_comm u (p:V), across_inner, norm_smul, hu]; simp
    have n2 : ‖p‖ ^ 2 = ∑ i, g (b i) * g (b i) := by
      rw [← b.sum_sq_norm_inner_right p]
      refine Finset.sum_congr rfl fun i _ => ?_
      have : inner ℝ (b i) p = g (b i) := by
        rw [hG, real_inner_comm]
        exact (Submodule.inner_orthogonalProjectionOnto_eq_of_mem_right (b i) G)
      rw [this, Real.norm_eq_abs, sq_abs, pow_two]
    rw [n1, n2, hG u, real_inner_comm]
  have fin : (lift u a : Across u →ₗ[ℝ] V).normDet ^ 2 = (‖g‖ / g u) ^ 2 := by
    rw [sq, nG, div_pow, split]
    have : ∀ i, a (b i) * a (b i) = (g (b i) * g (b i)) * ((g u) ^ 2)⁻¹ := fun i => by
      simp only [ha, smul_apply, ContinuousLinearMap.comp_apply, Submodule.subtypeL_apply, smul_eq_mul]; field_simp
    rw [Finset.sum_congr rfl fun i _ => this i, ← Finset.sum_mul]; field_simp; ring
  exact (sq_eq_sq₀ (LinearMap.normDet_nonneg _) (div_nonneg (norm_nonneg _) h.le)).1 fin

/-- Space is the plane across `u` times the line along it. -/
noncomputable def slices (u : V) (hu : ‖u‖ = 1) : (Across u) × ℝ ≃ᵐ V :=
  ((MeasurableEquiv.prodComm.trans ((LinearIsometryEquiv.toSpanUnitSingleton (𝕜 := ℝ) u hu).toHomeomorph.toMeasurableEquiv.prodCongr (MeasurableEquiv.refl _))).trans
    ((ℝ ∙ u).measurableEquivProd (0 : V)).symm)
theorem slices_apply {u : V} (hu : ‖u‖ = 1) (p : Across u × ℝ) : slices u hu p = (p.1 : V) + p.2 • u := by
  have h : slices u hu p = (((LinearIsometryEquiv.toSpanUnitSingleton (𝕜 := ℝ) u hu p.2 : (ℝ ∙ u : Submodule ℝ V)) : V) + (p.1 : V)) +ᵥ (0 : V) :=
    (ℝ ∙ u).measurableEquivProd_symm_apply (0 : V) _
  rw [h]; simp [add_comm]
theorem slices_volume {u : V} (hu : ‖u‖ = 1) : MeasurePreserving (slices u hu) := by
  have h1 := (ℝ ∙ u).measurePreserving_measurableEquivProd (0 : V)
  rw [InnerProductSpace.euclideanHausdorffMeasure_eq_volume] at h1
  have h2 : MeasurePreserving (LinearIsometryEquiv.toSpanUnitSingleton (𝕜 := ℝ) u hu) := LinearIsometryEquiv.measurePreserving _
  exact h1.symm.comp ((h2.prod (MeasurePreserving.id _)).comp Measure.measurePreserving_swap)
end Geo

#print axioms Geo.across_inner
#print axioms Geo.across_rank
#print axioms Geo.lift_injective
#print axioms Geo.lift_stretch
#print axioms Geo.slices_apply
#print axioms Geo.slices_volume
