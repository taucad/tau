import Mathlib.Analysis.InnerProductSpace.NormDet
import Mathlib.MeasureTheory.Function.Jacobian
import Mathlib.Analysis.Calculus.FDeriv.Measurable
/-! The area of a curved face: cut it into pieces so small that each is nearly flat. -/
set_option linter.unusedSectionVars false
namespace Geo
open MeasureTheory Module Metric Set Filter
open scoped NNReal ENNReal Topology

/-- What keeps points of one image at most `K` times as far apart as in another has at most `K ^ d` times its measure. -/
theorem image_measure_le {X Y Z : Type*} [EMetricSpace Y] [MeasurableSpace Y] [BorelSpace Y] [EMetricSpace Z] [MeasurableSpace Z] [BorelSpace Z]
    (f : X → Y) (g : X → Z) (s : Set X) (K : ℝ≥0) (d : ℕ) (h : ∀ x ∈ s, ∀ y ∈ s, edist (f x) (f y) ≤ K * edist (g x) (g y)) :
    μHE[d] (f '' s) ≤ K ^ d * μHE[d] (g '' s) := by
  rcases s.eq_empty_or_nonempty with rfl | ⟨x0, _⟩
  · simp
  have : Nonempty X := ⟨x0⟩
  let r := Function.invFunOn g s
  have hr : ∀ z ∈ g '' s, r z ∈ s ∧ g (r z) = z := fun z hz => ⟨Function.invFunOn_mem hz, Function.invFunOn_eq hz⟩
  have l : LipschitzOnWith K (f ∘ r) (g '' s) := by
    intro z hz w hw
    have := h _ (hr z hz).1 _ (hr w hw).1
    rwa [(hr z hz).2, (hr w hw).2] at this
  have e : (f ∘ r) '' (g '' s) = f '' s := by
    ext y; constructor
    · rintro ⟨z, hz, rfl⟩; exact ⟨_, (hr z hz).1, rfl⟩
    · rintro ⟨x, hx, rfl⟩
      refine ⟨g x, ⟨x, hx, rfl⟩, ?_⟩
      have q := hr (g x) ⟨x, hx, rfl⟩
      have := h _ q.1 _ hx
      rw [q.2, edist_self, mul_zero] at this
      exact edist_eq_zero.1 (le_antisymm this bot_le)
  rw [← e]
  have m := l.hausdorffMeasure_image_le (d := d) (Nat.cast_nonneg d)
  simp only [Measure.euclideanHausdorffMeasure_def, Measure.smul_apply, ENNReal.smul_def, smul_eq_mul]
  rw [ENNReal.rpow_natCast] at m
  calc _ ≤ _ * ((K:ℝ≥0∞) ^ d * μH[d] (g '' s)) := by gcongr
    _ = _ := by ring

variable {U V : Type*} [NormedAddCommGroup U] [InnerProductSpace ℝ U] [FiniteDimensional ℝ U] [MeasurableSpace U] [BorelSpace U]
  [NormedAddCommGroup V] [InnerProductSpace ℝ V] [FiniteDimensional ℝ V] [MeasurableSpace V] [BorelSpace V]

/-- How much a linear map stretches area does not jump. -/
theorem stretch_cont : Continuous fun A : U →L[ℝ] V => (A : U →ₗ[ℝ] V).normDet := by
  have := FiniteDimensional.complete ℝ U; have := FiniteDimensional.complete ℝ V
  have e : (fun A : U →L[ℝ] V => (A : U →ₗ[ℝ] V).normDet) = fun A => Real.sqrt ((A.adjoint ∘L A).det) := by
    funext A
    have := A.normDet_sq
    simp only [RCLike.ofReal_real_eq_id, id] at this
    rw [← this, Real.sqrt_sq (LinearMap.normDet_nonneg _)]
  rw [e]
  refine Real.continuous_sqrt.comp (ContinuousLinearMap.continuous_det.comp ?_)
  exact (ContinuousLinearMap.adjoint (𝕜 := ℝ) (E := U) (F := V)).continuous.clm_comp continuous_id

theorem stretch_pos {A : U →L[ℝ] V} (h : Function.Injective A) : 0 < (A : U →ₗ[ℝ] V).normDet := by
  refine lt_of_le_of_ne (LinearMap.normDet_nonneg _) (Ne.symm fun c => ?_)
  rw [LinearMap.normDet_eq_zero_iff_ker_ne_bot] at c
  exact c (LinearMap.ker_eq_bot.2 h)

/-- **A map that is nearly linear changes area nearly as the linear one does.** -/
theorem nearly_flat (A : U →L[ℝ] V) (h : Function.Injective A) (k : ℝ≥0) (hk : 1 < k) : ∃ δ : ℝ≥0, 0 < δ ∧ ∀ (s : Set U) (f : U → V),
    ApproximatesLinearOn f A s δ →
    μHE[finrank ℝ U] (f '' s) ≤ k ^ finrank ℝ U * (ENNReal.ofReal (A : U →ₗ[ℝ] V).normDet * volume s) ∧
    ENNReal.ofReal (A : U →ₗ[ℝ] V).normDet * volume s ≤ k ^ finrank ℝ U * μHE[finrank ℝ U] (f '' s) := by
  obtain ⟨C, hC, anti⟩ := (A : U →ₗ[ℝ] V).exists_antilipschitzWith (LinearMap.ker_eq_bot.2 h)
  have k0 : (0:ℝ) < k := by exact_mod_cast zero_lt_one.trans hk
  have k1 : (1:ℝ) < k := by exact_mod_cast hk
  have C0 : (0:ℝ) < C := by exact_mod_cast hC
  let e : ℝ := (1 - 1 / k) / C
  have e0 : 0 < e := div_pos (by rw [sub_pos, div_lt_one k0]; exact k1) C0
  refine ⟨⟨e, e0.le⟩, by exact_mod_cast e0, fun s f hf => ?_⟩
  have eC : e * C = 1 - 1 / k := div_mul_cancel₀ _ C0.ne'
  have kk : (k:ℝ) * (1 / k) = 1 := mul_one_div_cancel k0.ne'
  have inv1 : 2 ≤ (k:ℝ) + 1 / k := by
    have : 0 ≤ ((k:ℝ) - 1) ^ 2 * (1 / k) := by positivity
    nlinarith
  rw [← LinearMap.euclideanHausdorffMeasure_image_eq_normDet_mul_volume]
  have near : ∀ x ∈ s, ∀ y ∈ s, dist (f x) (f y) ≤ k * dist (A x) (A y) ∧ dist (A x) (A y) ≤ k * dist (f x) (f y) := by
    intro x hx y hy
    have a : ‖f x - f y - A (x - y)‖ ≤ e * ‖x - y‖ := hf x hx y hy
    have b : ‖x - y‖ ≤ C * ‖A (x - y)‖ := by have := anti.le_mul_dist x y; rwa [dist_eq_norm, dist_eq_norm, ← map_sub] at this
    rw [dist_eq_norm, dist_eq_norm, ← map_sub]
    have c : ‖f x - f y - A (x - y)‖ ≤ (1 - 1 / k) * ‖A (x - y)‖ := by
      rw [← eC, mul_assoc]; exact a.trans (mul_le_mul_of_nonneg_left b e0.le)
    have p := norm_nonneg (A (x - y))
    constructor
    · have := norm_le_insert' (f x - f y) (A (x - y)); nlinarith
    · have := norm_le_insert (f x - f y) (A (x - y))
      have q : (1 / (k:ℝ)) * ‖A (x - y)‖ ≤ ‖f x - f y‖ := by
        have := norm_sub_norm_le (A (x - y)) (f x - f y); rw [norm_sub_rev] at this; nlinarith
      calc ‖A (x - y)‖ = k * ((1 / k) * ‖A (x - y)‖) := by rw [← mul_assoc, kk, one_mul]
        _ ≤ _ := by gcongr
  have up : ∀ a b : ℝ, 0 ≤ b → a ≤ k * b → ENNReal.ofReal a ≤ k * ENNReal.ofReal b := by
    intro a b hb h
    calc ENNReal.ofReal a ≤ ENNReal.ofReal (k * b) := ENNReal.ofReal_le_ofReal h
      _ = _ := by rw [ENNReal.ofReal_mul k.coe_nonneg, ENNReal.ofReal_coe_nnreal]
  constructor
  · exact image_measure_le f A s k _ fun x hx y hy => by rw [edist_dist, edist_dist]; exact up _ _ dist_nonneg (near x hx y hy).1
  · exact image_measure_le A f s k _ fun x hx y hy => by rw [edist_dist, edist_dist]; exact up _ _ dist_nonneg (near x hx y hy).2

/-- Where a map is nearly linear, its slope is nearly that of the linear map, but for a set without area. -/
theorem slope_near {A : U →L[ℝ] V} {δ : ℝ≥0} {f : U → V} {s : Set U} {f' : U → U →L[ℝ] V} (hf : ApproximatesLinearOn f A s δ) (hs : MeasurableSet s)
    (hf' : ∀ x ∈ s, HasFDerivWithinAt f (f' x) s x) : ∀ᵐ x ∂volume.restrict s, ‖f' x - A‖ ≤ finrank ℝ V * finrank ℝ U * δ := by
  let b := stdOrthonormalBasis ℝ V
  let c := stdOrthonormalBasis ℝ U
  -- One coordinate at a time, carried back along a direction.
  let L : Fin (finrank ℝ V) → Fin (finrank ℝ U) → V →L[ℝ] U := fun i j => (innerSL ℝ (b i)).smulRight (c j)
  have hL : ∀ i j, ‖L i j‖ ≤ 1 := by
    intro i j
    simp only [L, ContinuousLinearMap.norm_smulRight_apply, innerSL_apply_norm, OrthonormalBasis.norm_eq_one, mul_one, le_refl]
  have each : ∀ i j, ∀ᵐ x ∂volume.restrict s, ‖(L i j) ∘L f' x - (L i j) ∘L A‖₊ ≤ δ := by
    intro i j
    refine ApproximatesLinearOn.norm_fderiv_sub_le volume (f := L i j ∘ f) ?_ hs _ fun x hx => (L i j).hasFDerivAt.comp_hasFDerivWithinAt x (hf' x hx)
    intro x hx y hy
    have := hf x hx y hy
    calc ‖L i j (f x) - L i j (f y) - (L i j ∘L A) (x - y)‖ = ‖L i j (f x - f y - A (x - y))‖ := by simp [map_sub]
      _ ≤ ‖L i j‖ * ‖f x - f y - A (x - y)‖ := (L i j).le_opNorm _
      _ ≤ 1 * (δ * ‖x - y‖) := by gcongr; exact hL i j
      _ = _ := one_mul _
  filter_upwards [ae_all_iff.2 fun i => ae_all_iff.2 (each i)] with x hx
  by_cases z : finrank ℝ U = 0
  · have := finrank_zero_iff.1 z
    have : f' x - A = 0 := by ext v; rw [Subsingleton.elim v 0]; simp
    rw [this, norm_zero]; positivity
  let j : Fin (finrank ℝ U) := ⟨0, Nat.pos_of_ne_zero z⟩
  refine ContinuousLinearMap.opNorm_le_bound _ (by positivity) fun v => ?_
  have co : ∀ i, |inner ℝ (b i) ((f' x - A) v)| ≤ δ * ‖v‖ := by
    intro i
    have e := ((L i j) ∘L f' x - (L i j) ∘L A).le_opNorm v
    have : ‖((L i j) ∘L f' x - (L i j) ∘L A) v‖ = |inner ℝ (b i) ((f' x - A) v)| := by
      simp only [L, sub_apply, ContinuousLinearMap.comp_apply, ContinuousLinearMap.smulRight_apply, innerSL_apply_apply, ← sub_smul,
        norm_smul, OrthonormalBasis.norm_eq_one, mul_one, Real.norm_eq_abs, inner_sub_right]
    rw [this] at e
    exact e.trans (mul_le_mul_of_nonneg_right (by exact_mod_cast hx i j) (norm_nonneg _))
  calc ‖(f' x - A) v‖ = ‖∑ i, inner ℝ (b i) ((f' x - A) v) • b i‖ := by rw [b.sum_repr']
    _ ≤ ∑ i, ‖inner ℝ (b i) ((f' x - A) v) • b i‖ := norm_sum_le _ _
    _ ≤ ∑ _i : Fin (finrank ℝ V), δ * ‖v‖ := Finset.sum_le_sum fun i _ => by rw [norm_smul, b.norm_eq_one, mul_one]; exact co i
    _ = finrank ℝ V * 1 * δ * ‖v‖ := by simp; ring
    _ ≤ _ := by gcongr; exact_mod_cast Nat.one_le_iff_ne_zero.2 z

/-- The area of a curved face, one nearly flat piece at a time: right but for a factor as near to one as one likes. -/
theorem area_nearly {f : U → V} {s : Set U} {f' : U → U →L[ℝ] V} (hs : MeasurableSet s) (hf' : ∀ x ∈ s, HasFDerivWithinAt f (f' x) s x)
    (inj : InjOn f s) (rank : ∀ x ∈ s, Function.Injective (f' x)) (k : ℝ≥0) (hk : 1 < k) :
    μHE[finrank ℝ U] (f '' s) ≤ k ^ (finrank ℝ U + 1) * ∫⁻ x in s, ENNReal.ofReal (f' x : U →ₗ[ℝ] V).normDet ∧
    ∫⁻ x in s, ENNReal.ofReal (f' x : U →ₗ[ℝ] V).normDet ≤ k ^ (finrank ℝ U + 1) * μHE[finrank ℝ U] (f '' s) := by
  rcases s.eq_empty_or_nonempty with rfl | hne
  · simp
  have k0 : (0:ℝ) < k := by exact_mod_cast zero_lt_one.trans hk
  have k1 : (1:ℝ) < k := by exact_mod_cast hk
  have choice : ∀ A : U →L[ℝ] V, ∃ δ : ℝ≥0, 0 < δ ∧ (Function.Injective A →
      (∀ B : U →L[ℝ] V, ‖B - A‖ ≤ finrank ℝ V * finrank ℝ U * δ →
        (A : U →ₗ[ℝ] V).normDet ≤ k * (B : U →ₗ[ℝ] V).normDet ∧ (B : U →ₗ[ℝ] V).normDet ≤ k * (A : U →ₗ[ℝ] V).normDet) ∧
      ∀ t : Set U, ApproximatesLinearOn f A t δ →
        μHE[finrank ℝ U] (f '' t) ≤ k ^ finrank ℝ U * (ENNReal.ofReal (A : U →ₗ[ℝ] V).normDet * volume t) ∧
        ENNReal.ofReal (A : U →ₗ[ℝ] V).normDet * volume t ≤ k ^ finrank ℝ U * μHE[finrank ℝ U] (f '' t)) := by
    intro A
    by_cases h : Function.Injective A
    · obtain ⟨δ, hδ, good⟩ := nearly_flat A h k hk
      have p := stretch_pos h
      have c1 : ∀ᶠ B : U →L[ℝ] V in 𝓝 A, (A : U →ₗ[ℝ] V).normDet < k * (B : U →ₗ[ℝ] V).normDet :=
        (stretch_cont.continuousAt.const_mul (k:ℝ)).eventually (lt_mem_nhds (by nlinarith))
      have c2 : ∀ᶠ B : U →L[ℝ] V in 𝓝 A, (B : U →ₗ[ℝ] V).normDet < k * (A : U →ₗ[ℝ] V).normDet :=
        stretch_cont.continuousAt.eventually (gt_mem_nhds (by nlinarith))
      obtain ⟨r, hr, near⟩ := Metric.eventually_nhds_iff.1 (c1.and c2)
      let n : ℝ := finrank ℝ V * finrank ℝ U + 1
      have n0 : 0 < n := by positivity
      have q0 : 0 < r / (2 * n) := by positivity
      refine ⟨min δ (r / (2 * n)).toNNReal, lt_min hδ (Real.toNNReal_pos.2 q0), fun _ => ⟨fun B hB => ?_, fun t ht => good t f (ht.mono_num (min_le_left _ _))⟩⟩
      have : dist B A < r := by
        rw [dist_eq_norm]
        have a : ((min δ (r / (2 * n)).toNNReal : ℝ≥0) : ℝ) ≤ r / (2 * n) := by
          have : ((min δ (r / (2 * n)).toNNReal : ℝ≥0) : ℝ) ≤ ((r / (2 * n)).toNNReal : ℝ≥0) := NNReal.coe_le_coe.2 (min_le_right _ _)
          rwa [Real.coe_toNNReal _ q0.le] at this
        calc ‖B - A‖ ≤ _ := hB
          _ ≤ n * (r / (2 * n)) := by gcongr; simp [n]
          _ = r / 2 := by field_simp
          _ < r := by linarith
      exact ⟨(near this).1.le, (near this).2.le⟩
    · exact ⟨1, one_pos, fun c => absurd c h⟩
  choose r hr good using choice
  obtain ⟨t, A, dis, mt, cover, approx, val⟩ := exists_partition_approximatesLinearOn_of_hasFDerivWithinAt f s f' hf' r fun A => (hr A).ne'
  have hA : ∀ n, Function.Injective (A n) := fun n => by obtain ⟨y, hy, e⟩ := val hne n; rw [e]; exact rank y hy
  have ms : ∀ n, MeasurableSet (s ∩ t n) := fun n => hs.inter (mt n)
  have ds : Pairwise (Function.onFun Disjoint fun n => s ∩ t n) := fun i j h => (dis h).mono inter_subset_right inter_subset_right
  have es : s = ⋃ n, s ∩ t n := by rw [← inter_iUnion]; exact (inter_eq_left.2 cover).symm
  have part : ∀ n, μHE[finrank ℝ U] (f '' (s ∩ t n)) ≤ k ^ (finrank ℝ U + 1) * ∫⁻ x in s ∩ t n, ENNReal.ofReal (f' x : U →ₗ[ℝ] V).normDet ∧
      ∫⁻ x in s ∩ t n, ENNReal.ofReal (f' x : U →ₗ[ℝ] V).normDet ≤ k ^ (finrank ℝ U + 1) * μHE[finrank ℝ U] (f '' (s ∩ t n)) := by
    intro n
    obtain ⟨g1, g2⟩ := good (A n) (hA n)
    obtain ⟨g3, g4⟩ := g2 _ (approx n)
    have sl := slope_near (approx n) (ms n) fun x hx => (hf' x hx.1).mono inter_subset_left
    have co : ∀ x : ℝ, ENNReal.ofReal (k * x) = k * ENNReal.ofReal x := fun x => by rw [ENNReal.ofReal_mul k.coe_nonneg, ENNReal.ofReal_coe_nnreal]
    have i1 : ENNReal.ofReal (A n : U →ₗ[ℝ] V).normDet * volume (s ∩ t n) ≤ k * ∫⁻ x in s ∩ t n, ENNReal.ofReal (f' x : U →ₗ[ℝ] V).normDet := by
      rw [← lintegral_const_mul' _ _ ENNReal.coe_ne_top, ← setLIntegral_const]
      refine lintegral_mono_ae (sl.mono fun x hx => ?_)
      rw [← co]; exact ENNReal.ofReal_le_ofReal (g1 _ hx).1
    have i2 : ∫⁻ x in s ∩ t n, ENNReal.ofReal (f' x : U →ₗ[ℝ] V).normDet ≤ k * (ENNReal.ofReal (A n : U →ₗ[ℝ] V).normDet * volume (s ∩ t n)) := by
      rw [← mul_assoc, ← setLIntegral_const]
      refine lintegral_mono_ae (sl.mono fun x hx => ?_)
      rw [← co]; exact ENNReal.ofReal_le_ofReal (g1 _ hx).2
    constructor
    · calc _ ≤ _ := g3
        _ ≤ k ^ finrank ℝ U * (k * ∫⁻ x in s ∩ t n, ENNReal.ofReal (f' x : U →ₗ[ℝ] V).normDet) := by gcongr
        _ = _ := by rw [pow_succ, mul_assoc]
    · calc _ ≤ _ := i2
        _ ≤ k * (k ^ finrank ℝ U * μHE[finrank ℝ U] (f '' (s ∩ t n))) := by gcongr
        _ = _ := by rw [pow_succ]; ring
  have cont : ContinuousOn f s := fun x hx => (hf' x hx).continuousWithinAt
  have e1 : μHE[finrank ℝ U] (f '' s) = ∑' n, μHE[finrank ℝ U] (f '' (s ∩ t n)) := by
    conv_lhs => rw [es, image_iUnion]
    refine measure_iUnion (fun i j h => ?_) fun n => (ms n).image_of_continuousOn_injOn (cont.mono inter_subset_left) (inj.mono inter_subset_left)
    exact disjoint_image_image fun x hx y hy e => (disjoint_left.1 (ds h) hx) (inj hx.1 hy.1 e ▸ hy)
  have e2 : ∫⁻ x in s, ENNReal.ofReal (f' x : U →ₗ[ℝ] V).normDet = ∑' n, ∫⁻ x in s ∩ t n, ENNReal.ofReal (f' x : U →ₗ[ℝ] V).normDet := by
    conv_lhs => rw [es]
    exact lintegral_iUnion ms ds _
  rw [e1, e2, ← ENNReal.tsum_mul_left, ← ENNReal.tsum_mul_left]
  exact ⟨ENNReal.tsum_le_tsum fun n => (part n).1, ENNReal.tsum_le_tsum fun n => (part n).2⟩

theorem le_of_factors {a b : ℝ≥0∞} (d : ℕ) (h : ∀ k : ℝ≥0, 1 < k → a ≤ k ^ d * b) : a ≤ b := by
  have t : Tendsto (fun k : ℝ≥0 => (k:ℝ≥0∞) ^ d * b) (𝓝[>] 1) (𝓝 (((1:ℝ≥0):ℝ≥0∞) ^ d * b)) := by
    refine Tendsto.mono_left ?_ nhdsWithin_le_nhds
    refine ENNReal.Tendsto.mul_const ?_ (.inl (by simp))
    exact ((ENNReal.continuous_pow d).tendsto _).comp (ENNReal.tendsto_coe.2 tendsto_id)
  have := ge_of_tendsto t (eventually_nhdsWithin_of_forall fun k hk => h k hk)
  simpa using this

/-- **The area of a curved face is the integral of how much its map stretches area.** -/
theorem area_formula {f : U → V} {s : Set U} {f' : U → U →L[ℝ] V} (hs : MeasurableSet s) (hf' : ∀ x ∈ s, HasFDerivWithinAt f (f' x) s x)
    (inj : InjOn f s) (rank : ∀ x ∈ s, Function.Injective (f' x)) :
    μHE[finrank ℝ U] (f '' s) = ∫⁻ x in s, ENNReal.ofReal (f' x : U →ₗ[ℝ] V).normDet :=
  le_antisymm (le_of_factors _ fun k hk => (area_nearly hs hf' inj rank k hk).1) (le_of_factors _ fun k hk => (area_nearly hs hf' inj rank k hk).2)

/-- What is spread over a curved face, added up on the flat piece it is a map of. -/
theorem face_measure {f : U → V} {s : Set U} (hs : MeasurableSet s) (hd : ∀ x ∈ s, DifferentiableAt ℝ f x)
    (inj : InjOn f s) (rank : ∀ x ∈ s, Function.Injective (fderiv ℝ f x)) :
    Measure.map (s.domRestrict f) (Measure.comap (↑) ((volume : Measure U).withDensity fun x => ENNReal.ofReal (fderiv ℝ f x : U →ₗ[ℝ] V).normDet)) =
      (μHE[finrank ℝ U]).restrict (f '' s) := by
  have := FiniteDimensional.complete ℝ V
  have cont : ContinuousOn f s := fun x hx => (hd x hx).continuousAt.continuousWithinAt
  have em : MeasurableEmbedding (s.domRestrict f) := cont.measurableEmbedding hs inj
  ext t ht
  have e : ((↑) : s → U) '' (s.domRestrict f ⁻¹' t) = s ∩ f ⁻¹' t := by ext x; simp [and_comm]
  have m1 : MeasurableSet (s ∩ f ⁻¹' t) := e ▸ hs.subtype_image (em.measurable ht)
  rw [em.map_apply, (MeasurableEmbedding.subtype_coe hs).comap_apply, Measure.restrict_apply ht]
  rw [e, withDensity_apply _ m1, ← area_formula m1 (fun x hx => (hd x hx.1).hasFDerivAt.hasFDerivWithinAt) (inj.mono inter_subset_left) fun x hx => rank x hx.1]
  congr 1; ext y; constructor
  · rintro ⟨x, ⟨h1, h2⟩, rfl⟩; exact ⟨h2, x, h1, rfl⟩
  · rintro ⟨h2, x, h1, rfl⟩; exact ⟨x, ⟨h1, h2⟩, rfl⟩
theorem slope_measurable (f : U → V) : Measurable fun x => (fderiv ℝ f x : U →ₗ[ℝ] V).normDet := by
  have := FiniteDimensional.complete ℝ V
  exact stretch_cont.measurable.comp (measurable_fderiv ℝ f)
theorem face_integrable {f : U → V} {s : Set U} (hs : MeasurableSet s) (hd : ∀ x ∈ s, DifferentiableAt ℝ f x)
    (inj : InjOn f s) (rank : ∀ x ∈ s, Function.Injective (fderiv ℝ f x)) (g : V → ℝ) :
    IntegrableOn g (f '' s) μHE[finrank ℝ U] ↔ IntegrableOn (fun x => (fderiv ℝ f x : U →ₗ[ℝ] V).normDet * g (f x)) s := by
  have cont : ContinuousOn f s := fun x hx => (hd x hx).continuousAt.continuousWithinAt
  rw [IntegrableOn, ← face_measure hs hd inj rank, (cont.measurableEmbedding hs inj).integrable_map_iff]
  simp only [Set.domRestrict_eq, ← Function.comp_assoc, ENNReal.ofReal]
  rw [← (MeasurableEmbedding.subtype_coe hs).integrable_map_iff, map_comap_subtype_coe hs,
    restrict_withDensity hs, integrable_withDensity_iff_integrable_coe_smul₀]
  · simp_rw [IntegrableOn, Real.coe_toNNReal _ (LinearMap.normDet_nonneg _), Function.comp_apply, smul_eq_mul]
  · exact (slope_measurable f).real_toNNReal.aemeasurable
theorem face_integral {f : U → V} {s : Set U} (hs : MeasurableSet s) (hd : ∀ x ∈ s, DifferentiableAt ℝ f x)
    (inj : InjOn f s) (rank : ∀ x ∈ s, Function.Injective (fderiv ℝ f x)) (g : V → ℝ) :
    ∫ y in f '' s, g y ∂μHE[finrank ℝ U] = ∫ x in s, (fderiv ℝ f x : U →ₗ[ℝ] V).normDet * g (f x) := by
  have cont : ContinuousOn f s := fun x hx => (hd x hx).continuousAt.continuousWithinAt
  rw [← face_measure hs hd inj rank, (cont.measurableEmbedding hs inj).integral_map]
  simp only [Set.domRestrict_apply, ← Function.comp_apply (f := g), ENNReal.ofReal]
  rw [← (MeasurableEmbedding.subtype_coe hs).integral_map, map_comap_subtype_coe hs,
    setIntegral_withDensity_eq_setIntegral_smul₀ (slope_measurable f).real_toNNReal.aemeasurable _ hs]
  congr with x
  rw [NNReal.smul_def, Real.coe_toNNReal _ (LinearMap.normDet_nonneg _), smul_eq_mul, Function.comp_apply]
end Geo

#print axioms Geo.image_measure_le
#print axioms Geo.stretch_cont
#print axioms Geo.stretch_pos
#print axioms Geo.nearly_flat
#print axioms Geo.slope_near
#print axioms Geo.area_nearly
#print axioms Geo.le_of_factors
#print axioms Geo.area_formula
#print axioms Geo.face_measure
#print axioms Geo.slope_measurable
#print axioms Geo.face_integrable
#print axioms Geo.face_integral
