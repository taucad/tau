import Mathlib.MeasureTheory.Integral.IntervalIntegral.FundThmCalculus
import Mathlib.Topology.PartitionOfUnity
import RealGraph
import RealClimb
/-! How fast the volume of `{x | F t x ≤ 0}` changes with `t`: as fast as its skin moves. -/
set_option linter.unusedSectionVars false
namespace Geo
open MeasureTheory Module Metric Set Filter
open scoped NNReal ENNReal Topology

variable {V : Type*} [NormedAddCommGroup V] [InnerProductSpace ℝ V] [FiniteDimensional ℝ V] [MeasurableSpace V] [BorelSpace V]

/-- How fast the skin moves outward: the change by the setting, over the slope. -/
noncomputable def speed (F : ℝ → V → ℝ) (t : ℝ) (x : V) : ℝ := -deriv (fun τ => F τ x) t / ‖fderiv ℝ (F t) x‖

/-! ## On one line -/
theorem move_little (φ g h : ℝ → ℝ) (I : Set ℝ) (M e c : ℝ) (hc : 0 < c) (he : 0 ≤ e) (hφ : Continuous φ) (cs : HasCompactSupport φ) (hg : Continuous g) (hh : Continuous h)
    (sup : ∀ s, φ s ≠ 0 → s ∈ I) (hM : ∀ s, |φ s| ≤ M) (up : ∀ s ∈ I, ∀ s' ∈ I, s ≤ s' → g s + c * (s' - s) ≤ g s') (near : ∀ s ∈ I, |g s - h s| ≤ e) :
    |(∫ s, {s | g s ≤ 0}.indicator φ s) - ∫ s, {s | h s ≤ 0}.indicator φ s| ≤ M * (4 * e / c) := by
  have M0 : 0 ≤ M := (abs_nonneg _).trans (hM 0)
  have ig : Integrable ({s | g s ≤ 0}.indicator φ) := (hφ.integrable_of_hasCompactSupport cs).indicator (isClosed_le hg continuous_const).measurableSet
  have ih : Integrable ({s | h s ≤ 0}.indicator φ) := (hφ.integrable_of_hasCompactSupport cs).indicator (isClosed_le hh continuous_const).measurableSet
  rw [← integral_sub ig ih]
  let D := {s | s ∈ I ∧ |g s| ≤ e}
  have out : ∀ s, s ∉ D → {s | g s ≤ 0}.indicator φ s - {s | h s ≤ 0}.indicator φ s = 0 := by
    intro s hs
    by_cases z : φ s = 0
    · simp [indicator, z]
    have sI := sup s z
    have far : e < |g s| := by by_contra q; exact hs ⟨sI, not_lt.1 q⟩
    have n := abs_le.1 (near s sI)
    have : g s ≤ 0 ↔ h s ≤ 0 := by
      rcases lt_abs.1 far with q | q
      · constructor <;> intro <;> linarith
      · constructor <;> intro <;> linarith
    simp only [indicator, mem_ofPred_eq, this, sub_self]
  rcases D.eq_empty_or_nonempty with em | ⟨a, aI, ha⟩
  · have : ∀ s, {s | g s ≤ 0}.indicator φ s - {s | h s ≤ 0}.indicator φ s = 0 := fun s => out s (by rw [em]; exact notMem_empty s)
    simp only [this, integral_zero, abs_zero]; positivity
  have small : ∀ s ∈ D, s ∈ Icc (a - 2 * e / c) (a + 2 * e / c) := by
    intro s ⟨sI, hs⟩
    have a1 := abs_le.1 ha; have a2 := abs_le.1 hs
    have key : |s - a| * c ≤ 2 * e := by
      rcases le_total s a with q | q
      · have := up s sI a aI q; rw [abs_of_nonpos (by linarith)]; nlinarith
      · have := up a aI s sI q; rw [abs_of_nonneg (by linarith)]; nlinarith
    have := abs_le.1 ((le_div_iff₀ hc).2 key)
    constructor <;> linarith
  have bound : ∀ s, ‖{s | g s ≤ 0}.indicator φ s - {s | h s ≤ 0}.indicator φ s‖ ≤ (Icc (a - 2 * e / c) (a + 2 * e / c)).indicator (fun _ => M) s := by
    intro s
    by_cases q : s ∈ D
    · rw [indicator_of_mem (small s q), Real.norm_eq_abs]
      have := hM s
      simp only [indicator, mem_ofPred_eq]
      split <;> split <;> simp <;> assumption
    · rw [out s q, norm_zero]; exact indicator_nonneg (fun _ _ => M0) s
  have w : 0 ≤ 2 * e / c := by positivity
  calc _ ≤ ∫ s, (Icc (a - 2 * e / c) (a + 2 * e / c)).indicator (fun _ => M) s :=
        norm_integral_le_of_norm_le ((integrable_indicator_iff measurableSet_Icc).2 (by simp)) (Eventually.of_forall bound)
    _ = M * (4 * e / c) := by
      rw [integral_indicator measurableSet_Icc, setIntegral_const, smul_eq_mul, Real.volume_real_Icc_of_le (by linarith)]; ring

/-- **A root moves as the function changes, over its slope**, also where the function has edges elsewhere. -/
theorem root_rate {Q : Type*} [NormedAddCommGroup Q] [NormedSpace ℝ Q] {Φ : Q × ℝ → ℝ} {q0 : Q} {s0 : ℝ} {Φ' : Q × ℝ →L[ℝ] ℝ}
    (h : HasFDerivAt Φ Φ' (q0, s0)) (h0 : Φ (q0, s0) = 0) (b : 0 < Φ' (0, 1)) {σ : Q → ℝ} {K : ℝ} (e0 : σ q0 = s0)
    (hσ : ∀ᶠ q in 𝓝 q0, Φ (q, σ q) = 0 ∧ |σ q - s0| ≤ K * ‖q - q0‖) :
    HasFDerivAt σ (-(Φ' (0, 1))⁻¹ • Φ'.comp (ContinuousLinearMap.inl ℝ Q ℝ)) q0 := by
  have O : (fun q => (q, σ q) - (q0, s0)) =O[𝓝 q0] fun q => q - q0 := by
    refine Asymptotics.IsBigO.of_bound (max 1 K) (hσ.mono fun q hq => ?_)
    rw [Prod.mk_sub_mk, Prod.norm_def, max_mul_of_nonneg _ _ (norm_nonneg _), one_mul]
    exact max_le_max le_rfl hq.2
  have tend : Tendsto (fun q => (q, σ q)) (𝓝 q0) (𝓝 (q0, s0)) := by
    have : Tendsto (fun q => (q, σ q) - (q0, s0)) (𝓝 q0) (𝓝 0) := O.trans_tendsto (by simpa using (continuous_id.sub continuous_const).tendsto (f := fun q : Q => q - q0) q0)
    simpa using this.add_const (q0, s0)
  have o := (hasFDerivAt_iff_isLittleO.1 h).comp_tendsto tend
  have o2 := (o.trans_isBigO O).const_mul_left (-(Φ' (0, 1))⁻¹)
  rw [hasFDerivAt_iff_isLittleO]
  refine o2.congr' (hσ.mono fun q hq => ?_) EventuallyEq.rfl
  have sp : ((q, σ q) - (q0, s0) : Q × ℝ) = (q - q0, 0) + (σ q - s0) • (0, 1) := by simp
  simp only [Function.comp, hq.1, h0, e0, sp, map_add, map_smul, smul_eq_mul, smul_apply, ContinuousLinearMap.comp_apply, ContinuousLinearMap.inl_apply]
  field_simp; ring

section
variable {F : ℝ → V → ℝ} {t0 : ℝ} {x0 u : V} {c L r : ℝ}
theorem Climb.one_root (C : Climb F t0 x0 u c L r) {t : ℝ} (ht : |t - t0| < r) {w : V} {s s' : ℝ} (h : w + s • u ∈ ball x0 r) (h' : w + s' • u ∈ ball x0 r) :
    s ≤ s' → F t (w + s • u) + c * (s' - s) ≤ F t (w + s' • u) := by
  intro l
  have e : w + s • u + (s' - s) • u = w + s' • u := by rw [add_assoc, ← add_smul]; congr 2; ring
  have := C.rises t (w + s • u) (s' - s) ht h (by linarith) (by rw [e]; exact h')
  rwa [e] at this
theorem Climb.root_eq (C : Climb F t0 x0 u c L r) {t : ℝ} (ht : |t - t0| < r) {w : V} {s s' : ℝ} (h : w + s • u ∈ ball x0 r) (h' : w + s' • u ∈ ball x0 r)
    (z : F t (w + s • u) = 0) (z' : F t (w + s' • u) = 0) : s = s' := by
  have p := C.steep
  rcases le_total s s' with l | l
  · have := C.one_root ht h h' l; nlinarith
  · have := C.one_root ht h' h l; nlinarith
/-- Near a root there is one on every line beside it and for every setting close by. -/
theorem Climb.root_near (C : Climb F t0 x0 u c L r) (cont : Continuous fun p : ℝ × V => F p.1 p.2) {w : V} {s0 : ℝ} (hb : w + s0 • u ∈ ball x0 r) (z : F t0 (w + s0 • u) = 0) :
    ∃ η > 0, ∀ t q, |t - t0| + ‖q - w‖ < η → ∃ σ, |σ - s0| ≤ L / c * (|t - t0| + ‖q - w‖) ∧ q + σ • u ∈ ball x0 r ∧ F t (q + σ • u) = 0 := by
  have p := C.steep; have L0 := C.wide; have r0 := C.room
  obtain ⟨m, hm, hmb⟩ := Metric.isOpen_iff.1 isOpen_ball _ hb
  refine ⟨min r (m / (L / c + 1)), lt_min r0 (by positivity), fun t q h => ?_⟩
  set d := |t - t0| + ‖q - w‖ with hd
  have d0 : 0 ≤ d := by positivity
  have h1 : d < r := h.trans_le (min_le_left _ _)
  have h2 : d * (L / c + 1) < m := (lt_div_iff₀ (by positivity)).1 (h.trans_le (min_le_right _ _))
  have ht : |t - t0| < r := by have := norm_nonneg (q - w); linarith
  set k := L / c * d with hk
  have k0 : 0 ≤ k := by positivity
  have ck : c * k = L * d := by rw [hk]; field_simp
  have inside : ∀ s, |s - s0| ≤ k → q + s • u ∈ ball x0 r := by
    intro s hs
    apply hmb
    rw [mem_ball, dist_eq_norm, show q + s • u - (w + s0 • u) = (q - w) + (s - s0) • u by rw [sub_smul]; abel]
    calc _ ≤ ‖q - w‖ + |s - s0| * 1 := by rw [← C.unit, ← Real.norm_eq_abs, ← norm_smul]; exact norm_add_le _ _
      _ ≤ d + k := by have := abs_nonneg (t - t0); linarith
      _ = d * (L / c + 1) := by rw [hk]; ring
      _ < m := h2
  have mid : |F t (q + s0 • u)| ≤ L * d := by
    have := C.steady t t0 (q + s0 • u) (w + s0 • u) ht (by simpa using r0) (inside s0 (by simpa using k0)) hb
    rwa [z, sub_zero, add_sub_add_right_eq_sub] at this
  have mid := abs_le.1 mid
  have i0 := inside s0 (by simpa using k0)
  have iu := inside (s0 + k) (by rw [add_sub_cancel_left, abs_of_nonneg k0])
  have il := inside (s0 - k) (by rw [sub_sub_cancel_left, abs_neg, abs_of_nonneg k0])
  have hi := C.one_root ht i0 iu (by linarith)
  have lo := C.one_root ht il i0 (by linarith)
  have cl : ContinuousOn (fun s => F t (q + s • u)) (Icc (s0 - k) (s0 + k)) := by
    have : Continuous fun s : ℝ => (t, q + s • u) := by fun_prop
    exact (cont.comp this).continuousOn
  obtain ⟨σ, hσ, e⟩ := intermediate_value_Icc (by linarith) cl (show (0:ℝ) ∈ _ from ⟨by nlinarith, by nlinarith⟩)
  have a : |σ - s0| ≤ k := abs_le.2 ⟨by linarith [hσ.1], by linarith [hσ.2]⟩
  exact ⟨σ, a, inside σ a, e⟩

/-- **Along one line, the material left grows as its end moves.** -/
theorem Climb.line_rate (C : Climb F t0 x0 u c L r) (cont : Continuous fun p : ℝ × V => F p.1 p.2) {ρ : V → ℝ} (hρ : Continuous ρ) (_cs : HasCompactSupport ρ)
    (sub : tsupport ρ ⊆ ball x0 r) {w : V} {s0 : ℝ} (hb : w + s0 • u ∈ ball x0 r) (z : F t0 (w + s0 • u) = 0) {F' : ℝ × V →L[ℝ] ℝ}
    (hF : HasFDerivAt (fun p : ℝ × V => F p.1 p.2) F' (t0, w + s0 • u)) (b : 0 < F' (0, u)) (cφ : HasCompactSupport fun s : ℝ => ρ (w + s • u)) :
    HasDerivAt (fun t => ∫ s : ℝ, {s | F t (w + s • u) ≤ 0}.indicator (fun s => ρ (w + s • u)) s) (ρ (w + s0 • u) * (-(F' (1, 0)) / F' (0, u))) t0 := by
  obtain ⟨η, hη, near⟩ := C.root_near cont hb z
  have p := C.steep
  have near' : ∀ t, ∃ σ, |t - t0| < min η r → |σ - s0| ≤ L / c * |t - t0| ∧ w + σ • u ∈ ball x0 r ∧ F t (w + σ • u) = 0 := by
    intro t
    by_cases h : |t - t0| < min η r
    · obtain ⟨σ, hσ⟩ := near t w (by simpa using h.trans_le (min_le_left _ _)); exact ⟨σ, fun _ => by simpa using hσ⟩
    · exact ⟨0, fun q => absurd q h⟩
  choose σ hσ using near'
  have nb : ∀ᶠ t in 𝓝 t0, |t - t0| < min η r :=
    Metric.eventually_nhds_iff.2 ⟨_, lt_min hη C.room, fun y hy => by rwa [Real.dist_eq] at hy⟩
  have e0 : σ t0 = s0 := by have := (hσ t0 (by simpa using ⟨hη, C.room⟩)).1; simp at this; linarith
  let φ : ℝ → ℝ := fun s => ρ (w + s • u)
  have cφ' : Continuous φ := by fun_prop
  have int : Integrable φ := cφ'.integrable_of_hasCompactSupport cφ
  -- the material on the line ends at the root
  have end_ : ∀ᶠ t in 𝓝 t0, (∫ s : ℝ, {s | F t (w + s • u) ≤ 0}.indicator φ s) = (∫ s in Iic s0, φ s) + ∫ s in s0..σ t, φ s := by
    filter_upwards [nb] with t ht
    obtain ⟨_, h2, h3⟩ := hσ t ht
    have htr := ht.trans_le (min_le_right _ _)
    have e : {s | F t (w + s • u) ≤ 0}.indicator φ = (Iic (σ t)).indicator φ := by
      funext s
      by_cases zs : φ s = 0
      · simp [indicator, zs]
      have sb : w + s • u ∈ ball x0 r := sub (subset_tsupport _ zs)
      have : F t (w + s • u) ≤ 0 ↔ s ≤ σ t := by
        constructor
        · intro h; by_contra q; have := C.one_root htr h2 sb (not_le.1 q).le; rw [h3] at this; nlinarith [not_le.1 q]
        · intro h; have := C.one_root htr sb h2 h; rw [h3] at this; nlinarith
      simp only [indicator, mem_ofPred_eq, this, mem_Iic]
    rw [e, integral_indicator measurableSet_Iic, intervalIntegral.integral_Iic_sub_Iic int.integrableOn int.integrableOn |>.symm]
    ring
  have sr : HasDerivAt σ (-(F' (1, 0)) / F' (0, u)) t0 := by
    let A : ℝ × ℝ →L[ℝ] ℝ × V := (ContinuousLinearMap.fst ℝ ℝ ℝ).prod ((ContinuousLinearMap.snd ℝ ℝ ℝ).smulRight u)
    have hA : HasFDerivAt (fun q : ℝ × ℝ => (q.1, w + q.2 • u)) A (t0, s0) := by
      have : (fun q : ℝ × ℝ => (q.1, w + q.2 • u)) = fun q => (0, w) + A q := by funext q; simp [A]
      rw [this]; exact A.hasFDerivAt.const_add _
    have h := HasFDerivAt.comp (t0, s0) (g := fun p : ℝ × V => F p.1 p.2) hF hA
    have b' : 0 < (F'.comp A) (0, 1) := by simpa [A] using b
    have := root_rate (Φ := fun q : ℝ × ℝ => F q.1 (w + q.2 • u)) (K := L / c) h z b' e0 (nb.mono fun t ht => ⟨(hσ t ht).2.2, (hσ t ht).1⟩)
    have := this.hasDerivAt
    convert this using 1
    simp [A]; field_simp
  refine HasDerivAt.congr_of_eventuallyEq ?_ end_
  have ftc := (intervalIntegral.integral_hasDerivAt_right (int.intervalIntegrable (a := s0) (b := σ t0)) (cφ'.stronglyMeasurableAtFilter _ _) cφ'.continuousAt)
  have := (ftc.comp t0 sr).const_add (∫ s in Iic s0, φ s)
  rw [e0] at this
  exact this
theorem line_support {ρ : V → ℝ} (cs : HasCompactSupport ρ) (hu : ‖u‖ = 1) (w : V) : HasCompactSupport fun s : ℝ => ρ (w + s • u) := by
  obtain ⟨R, hR⟩ := cs.isCompact.isBounded.subset_closedBall (0 : V)
  refine HasCompactSupport.intro (K := Icc (-(R + ‖w‖)) (R + ‖w‖)) isCompact_Icc fun s hs => ?_
  by_contra z
  have h := hR (subset_tsupport _ z)
  rw [mem_closedBall, dist_zero_right] at h
  refine hs (abs_le.1 ?_)
  calc |s| = ‖(w + s • u) - w‖ := by rw [add_sub_cancel_left, norm_smul, hu, mul_one, Real.norm_eq_abs]
    _ ≤ _ := (norm_sub_le _ _).trans (by linarith)

/-- A set that holds the same points for settings close by, on what is compact and has no skin. -/
theorem sign_stays (cont : Continuous fun p : ℝ × V => F p.1 p.2) {K : Set V} (hK : IsCompact K) (nz : ∀ x ∈ K, F t0 x ≠ 0) :
    ∀ᶠ t in 𝓝 t0, ∀ x ∈ K, (F t x ≤ 0 ↔ F t0 x ≤ 0) := by
  refine hK.eventually_forall_of_forall_eventually fun x hx => ?_
  have c1 : ContinuousAt (fun p : ℝ × V => F p.1 p.2) (t0, x) := cont.continuousAt
  have c2 : ContinuousAt (fun p : ℝ × V => F t0 p.2) (t0, x) := (cont.comp (continuous_const.prodMk continuous_snd)).continuousAt
  rcases lt_or_gt_of_ne (nz x hx) with h | h
  · filter_upwards [c1.eventually (gt_mem_nhds h), c2.eventually (gt_mem_nhds h)] with p a b
    exact ⟨fun _ => b.le, fun _ => a.le⟩
  · filter_upwards [c1.eventually (lt_mem_nhds h), c2.eventually (lt_mem_nhds h)] with p a b
    exact ⟨fun q => absurd q (not_le.2 a), fun q => absurd q (not_le.2 b)⟩

/-- **The rate near one point of the skin**: what `ρ` weighs there changes as the skin moves. -/
theorem Climb.local_rate (C : Climb F t0 x0 u c L r) (cont : Continuous fun p : ℝ × V => F p.1 p.2) {ρ : V → ℝ} (hρ : Continuous ρ) (cs : HasCompactSupport ρ)
    (sub : tsupport ρ ⊆ ball x0 r) (smooth : ∀ᵐ x ∂μHE[finrank ℝ (Across u)].restrict {x | F t0 x = 0}, DifferentiableAt ℝ (fun p : ℝ × V => F p.1 p.2) (t0, x)) :
    IntegrableOn (fun x => ρ x * speed F t0 x) {x | F t0 x = 0} μHE[finrank ℝ (Across u)] ∧
    HasDerivAt (fun t => ∫ x, {x | F t x ≤ 0}.indicator ρ x) (∫ x in {x | F t0 x = 0}, ρ x * speed F t0 x ∂μHE[finrank ℝ (Across u)]) t0 := by
  have hu := C.unit; have p := C.steep; have r0 := C.room
  have ct : ∀ t, Continuous (F t) := fun t => cont.comp (continuous_const.prodMk continuous_id)
  have skinM : MeasurableSet {x | F t0 x = 0} := (isClosed_eq (ct t0) continuous_const).measurableSet
  have t00 : |t0 - t0| < r := by simpa using r0
  -- the shadow of the skin, and the skin as a graph over it
  let Z : Set (Across u) := {w | ∃ s : ℝ, (w : V) + s • u ∈ ball x0 r ∧ F t0 (w + s • u) = 0}
  have pick : ∀ w : Across u, ∃ s : ℝ, w ∈ Z → (w : V) + s • u ∈ ball x0 r ∧ F t0 (w + s • u) = 0 := by
    intro w; by_cases h : w ∈ Z
    · obtain ⟨s, hs⟩ := h; exact ⟨s, fun _ => hs⟩
    · exact ⟨0, fun q => absurd q h⟩
  choose γ hγ using pick
  let G : Across u → V := fun w => (w : V) + γ w • u
  have nearZ : ∀ w ∈ Z, ∀ᶠ q in 𝓝 w, q ∈ Z ∧ F t0 (q + γ q • u) = 0 ∧ |γ q - γ w| ≤ L / c * ‖q - w‖ := by
    intro w hw
    obtain ⟨hb, z⟩ := hγ w hw
    obtain ⟨η, hη, near⟩ := C.root_near cont hb z
    refine Metric.eventually_nhds_iff.2 ⟨η, hη, fun q hq => ?_⟩
    have nq : ‖(q : V) - w‖ = ‖q - w‖ := by rw [← Submodule.coe_sub]; rfl
    obtain ⟨σ, h1, h2, h3⟩ := near t0 q (by rw [nq, ← dist_eq_norm]; simpa using hq)
    have qZ : q ∈ Z := ⟨σ, h2, h3⟩
    have e := C.root_eq t00 h2 (hγ q qZ).1 h3 (hγ q qZ).2
    refine ⟨qZ, (hγ q qZ).2, ?_⟩
    rw [sub_self, abs_zero, zero_add, nq] at h1
    rw [← e]; exact h1
  have openZ : IsOpen Z := isOpen_iff_mem_nhds.2 fun w hw => (nearZ w hw).mono fun q hq => hq.1
  let P : V → Across u := (Across u).orthogonalProjectionOnto
  have pu : (Across u).orthogonalProjectionOnto u = 0 :=
    Submodule.orthogonalProjectionOnto_orthogonalComplement_singleton_eq_zero u
  have injG : Function.Injective G := by
    intro w w' h
    have : (Across u).orthogonalProjectionOnto (G w) = (Across u).orthogonalProjectionOnto (G w') := by rw [h]
    simpa [G, pu] using this
  have line : ∀ x : V, x = (P x : V) + inner ℝ u x • u := by
    intro x
    have := (ℝ ∙ u).starProjection_add_starProjection_orthogonal x
    rw [Submodule.starProjection_unit_singleton ℝ hu] at this
    rw [add_comm]; exact this.symm
  have onG : ∀ x, x ∈ ball x0 r → F t0 x = 0 → P x ∈ Z ∧ G (P x) = x := by
    intro x hx hz
    have e := line x
    have m : P x ∈ Z := ⟨inner ℝ u x, by rwa [← e], by rwa [← e]⟩
    refine ⟨m, ?_⟩
    have := C.root_eq t00 (hγ _ m).1 (by rwa [← e]) (hγ _ m).2 (by rwa [← e])
    show (P x : V) + γ (P x) • u = x
    rw [this]; exact e.symm
  -- where the skin has no slope of its own, its shadow has no area
  let bad : Set V := {x | F t0 x = 0 ∧ ¬ DifferentiableAt ℝ (fun p : ℝ × V => F p.1 p.2) (t0, x)}
  have bad0 : μHE[finrank ℝ (Across u)] bad = 0 := by
    have := ae_iff.1 ((ae_restrict_iff' skinM).1 smooth)
    convert this using 2; ext x; simp [bad]
  have shadow0 : volume (P '' bad) = 0 := by
    rw [← InnerProductSpace.euclideanHausdorffMeasure_eq_volume]
    have := image_measure_le P id bad 1 (finrank ℝ (Across u)) fun x _ y _ => by
      simpa using ((Across u).lipschitzWith_orthogonalProjectionOnto.edist_le_mul x y)
    rw [image_id, bad0, mul_zero] at this
    exact le_antisymm this bot_le
  let N := toMeasurable volume (P '' bad)
  have N0 : volume N = 0 := by rw [measure_toMeasurable, shadow0]
  let S := Z \ N
  have mS : MeasurableSet S := openZ.measurableSet.diff (measurableSet_toMeasurable _ _)
  have PG : ∀ w, P (G w) = w := fun w => by simp [P, G, pu]
  -- the graph has a slope wherever the skin has one
  have rateG : ∀ w ∈ Z, DifferentiableAt ℝ (fun p : ℝ × V => F p.1 p.2) (t0, G w) →
      0 < fderiv ℝ (F t0) (G w) u ∧ HasFDerivAt G (lift u (-(fderiv ℝ (F t0) (G w) u)⁻¹ • (fderiv ℝ (F t0) (G w)).comp (Across u).subtypeL)) w ∧
      HasDerivAt (fun t => ∫ s : ℝ, {s | F t (w + s • u) ≤ 0}.indicator (fun s => ρ (w + s • u)) s) (‖fderiv ℝ (F t0) (G w)‖ / fderiv ℝ (F t0) (G w) u * (ρ (G w) * speed F t0 (G w))) t0 := by
    intro w hw hd
    obtain ⟨hb, z⟩ := hγ w hw
    have hF := hd.hasFDerivAt
    set F' := fderiv ℝ (fun p : ℝ × V => F p.1 p.2) (t0, G w) with hF'
    have hx : HasFDerivAt (F t0) (F'.comp (ContinuousLinearMap.inr ℝ ℝ V)) (G w) := by
      have : HasFDerivAt (fun x : V => (t0, x)) (ContinuousLinearMap.inr ℝ ℝ V) (G w) := hasFDerivAt_prodMk_right t0 (G w)
      exact HasFDerivAt.comp (G w) (g := fun p : ℝ × V => F p.1 p.2) hF this
    have ht : HasDerivAt (fun τ => F τ (G w)) (F' (1, 0)) t0 := by
      have : HasFDerivAt (fun τ : ℝ => (τ, G w)) (ContinuousLinearMap.inl ℝ ℝ V) t0 := hasFDerivAt_prodMk_left t0 (G w)
      have := (HasFDerivAt.comp t0 (g := fun p : ℝ × V => F p.1 p.2) hF this).hasDerivAt
      exact this
    have climb : c ≤ F' (0, u) := by
      have hl : HasDerivAt (fun s : ℝ => F t0 (G w + s • u)) (F' (0, u)) 0 := by
        have h1 : HasDerivAt (fun s : ℝ => G w + s • u) u 0 := by simpa using ((hasDerivAt_id (0:ℝ)).smul_const u).const_add (G w)
        have h2 : HasFDerivAt (F t0) (F'.comp (ContinuousLinearMap.inr ℝ ℝ V)) (G w + (0:ℝ) • u) := by simpa using hx
        exact h2.comp_hasDerivAt (0:ℝ) h1
      have t := hl.tendsto_slope_zero_right
      refine ge_of_tendsto t ?_
      obtain ⟨m, hm, hmb⟩ := Metric.isOpen_iff.1 isOpen_ball _ hb
      have : ∀ᶠ s in 𝓝[>] (0:ℝ), s < m := nhdsWithin_le_nhds (gt_mem_nhds hm)
      filter_upwards [this, self_mem_nhdsWithin] with s hs (s0 : 0 < s)
      have q := C.rises t0 (G w) s t00 hb s0.le (hmb (by rw [mem_ball, dist_eq_norm, add_sub_cancel_left, norm_smul, hu, mul_one, Real.norm_eq_abs, abs_of_pos s0]; exact hs))
      simp only [zero_add, zero_smul, add_zero, smul_eq_mul]
      rw [← div_eq_inv_mul, le_div_iff₀ s0]; linarith
    have b : 0 < F' (0, u) := p.trans_le climb
    have eg : fderiv ℝ (F t0) (G w) = F'.comp (ContinuousLinearMap.inr ℝ ℝ V) := hx.fderiv
    have eu : fderiv ℝ (F t0) (G w) u = F' (0, u) := by rw [eg]; simp
    refine ⟨by rw [eu]; exact b, ?_, ?_⟩
    · let A : Across u × ℝ →L[ℝ] V := (Across u).subtypeL.comp (ContinuousLinearMap.fst ℝ _ ℝ) + (ContinuousLinearMap.snd ℝ (Across u) ℝ).smulRight u
      have hA : (fun q : Across u × ℝ => (q.1 : V) + q.2 • u) = A := by funext q; simp [A]
      have h1 : HasFDerivAt (fun q : Across u × ℝ => F t0 ((q.1 : V) + q.2 • u)) ((fderiv ℝ (F t0) (G w)).comp A) (w, γ w) := by
        have h2 : HasFDerivAt (fun q : Across u × ℝ => (q.1 : V) + q.2 • u) A (w, γ w) := by rw [hA]; exact A.hasFDerivAt
        exact HasFDerivAt.comp (w, γ w) (g := F t0) (hx.differentiableAt.hasFDerivAt) h2
      have h3 := root_rate (K := L / c) (σ := γ) h1 z (by simp only [ContinuousLinearMap.comp_apply]; simpa [A, eu] using b) rfl ((nearZ w hw).mono fun q hq => ⟨hq.2.1, hq.2.2⟩)
      have h4 := ((Across u).subtypeL.hasFDerivAt (x := w)).add (h3.smul_const u)
      refine h4.congr_fderiv ?_
      ext v; simp [lift, A]
    · have h := C.line_rate cont hρ cs sub hb z hF b (line_support cs hu w)
      convert h using 1
      have n : ‖fderiv ℝ (F t0) (G w)‖ ≠ 0 := by
        intro h0; rw [norm_eq_zero] at h0; rw [h0] at eu; simp at eu; rw [← eu] at b; exact lt_irrefl _ b
      rw [speed, ht.deriv, eu]; field_simp
      change -(ρ (G w) * F' (1, 0)) = -(F' (1, 0) * ρ (G w)); ring
  have good : ∀ w ∈ S, DifferentiableAt ℝ (fun p : ℝ × V => F p.1 p.2) (t0, G w) := by
    intro w hw; by_contra q
    exact hw.2 (subset_toMeasurable _ _ ⟨G w, ⟨(hγ w hw.1).2, q⟩, PG w⟩)
  have dG : ∀ w ∈ S, DifferentiableAt ℝ G w := fun w hw => (rateG w hw.1 (good w hw)).2.1.differentiableAt
  have rk : ∀ w ∈ S, Function.Injective (fderiv ℝ G w) := fun w hw => by rw [(rateG w hw.1 (good w hw)).2.1.fderiv]; exact lift_injective hu _
  let ψ : ℝ → Across u → ℝ := fun t w => ∫ s : ℝ, {s | F t (w + s • u) ≤ 0}.indicator (fun s => ρ (w + s • u)) s
  let D : Across u → ℝ := S.indicator fun w => (fderiv ℝ G w : Across u →ₗ[ℝ] V).normDet * (ρ (G w) * speed F t0 (G w))
  obtain ⟨M, hM⟩ : ∃ M, ∀ x, |ρ x| ≤ M := by obtain ⟨M, hM⟩ := hρ.bounded_above_of_compact_support cs; exact ⟨M, hM⟩
  have M0 : 0 ≤ M := (abs_nonneg _).trans (hM 0)
  have intI : ∀ t, Integrable ({x | F t x ≤ 0}.indicator ρ) := fun t => (hρ.integrable_of_hasCompactSupport cs).indicator (isClosed_le (ct t) continuous_const).measurableSet
  have intP : ∀ t, Integrable (fun q : Across u × ℝ => {s | F t (q.1 + s • u) ≤ 0}.indicator (fun s => ρ (q.1 + s • u)) q.2) (volume.prod volume) := by
    intro t
    have := (slices_volume hu).integrable_comp_of_integrable (intI t)
    refine this.congr (Eventually.of_forall fun q => ?_)
    simp only [Function.comp, slices_apply, indicator, mem_ofPred_eq]
  have asψ : ∀ t, ∫ x, {x | F t x ≤ 0}.indicator ρ x = ∫ w, ψ t w := by
    intro t
    rw [← (slices_volume hu).integral_comp', Measure.volume_eq_prod, ← integral_prod _ (intP t)]
    refine integral_congr_ae (Eventually.of_forall fun q => ?_)
    simp only [slices_apply, indicator, mem_ofPred_eq]
  have mψ : ∀ t, AEStronglyMeasurable (ψ t) volume := fun t => (intP t).integral_prod_left.aestronglyMeasurable
  have dψ : ∀ᵐ w, HasDerivAt (fun t => ψ t w) (D w) t0 := by
    filter_upwards [measure_eq_zero_iff_ae_notMem.1 N0] with w hN
    by_cases hw : w ∈ Z
    · have hS : w ∈ S := ⟨hw, hN⟩
      obtain ⟨h1, h2, h3⟩ := rateG w hw (good w hS)
      have : D w = ‖fderiv ℝ (F t0) (G w)‖ / fderiv ℝ (F t0) (G w) u * (ρ (G w) * speed F t0 (G w)) := by
        simp only [D, indicator_of_mem hS]; rw [h2.fderiv, lift_stretch hu _ h1]
      rw [this]; exact h3
    · have : D w = 0 := indicator_of_notMem (fun h => hw h.1) _
      rw [this]
      have K : IsCompact (tsupport fun s : ℝ => ρ (w + s • u)) := line_support cs hu w
      have co : Continuous fun s : ℝ => (w : V) + s • u := by fun_prop
      have K2 := K.image co
      have st := sign_stays cont K2 (t0 := t0) (by
        rintro _ ⟨s, hs, rfl⟩ z
        exact hw ⟨s, sub (closure_minimal (t := (fun s : ℝ => (w : V) + s • u) ⁻¹' tsupport ρ) (fun s hs => subset_tsupport ρ hs) ((isClosed_tsupport ρ).preimage co) hs), z⟩)
      refine (hasDerivAt_const t0 (ψ t0 w)).congr_of_eventuallyEq (st.mono fun t ht => ?_)
      refine integral_congr_ae (Eventually.of_forall fun s => ?_)
      by_cases z : ρ (w + s • u) = 0
      · simp [indicator, z]
      · have := ht _ ⟨s, subset_tsupport _ z, rfl⟩
        simp only [indicator, mem_ofPred_eq, this]
  have mD : AEStronglyMeasurable D volume := by
    have seq : Tendsto (fun n : ℕ => 1 / ((n:ℝ) + 1)) atTop (𝓝[≠] 0) :=
      tendsto_nhdsWithin_iff.2 ⟨tendsto_one_div_add_atTop_nhds_zero_nat, Eventually.of_forall fun n => by simp; positivity⟩
    refine aestronglyMeasurable_of_tendsto_ae atTop (f := fun (n : ℕ) w => (1 / ((n:ℝ) + 1))⁻¹ • (ψ (t0 + 1 / ((n:ℝ) + 1)) w - ψ t0 w)) (fun n => ((mψ (t0 + 1 / ((n:ℝ) + 1))).sub (mψ t0)).const_smul ((1 / ((n:ℝ) + 1))⁻¹)) ?_
    filter_upwards [dψ] with w hw
    exact hw.tendsto_slope_zero.comp seq
  let bound : Across u → ℝ := (closedBall (P x0) r).indicator fun _ => M * (4 * L / c)
  have lip : ∀ w, LipschitzOnWith (Real.nnabs (bound w)) (fun t => ψ t w) (ball t0 r) := by
    intro w
    refine LipschitzOnWith.of_dist_le_mul fun t ht t' ht' => ?_
    rw [mem_ball, Real.dist_eq] at ht ht'
    have b0 : 0 ≤ bound w := indicator_nonneg (fun _ _ => by have := C.wide; positivity) _
    rw [Real.coe_nnabs, abs_of_nonneg b0, Real.dist_eq, Real.dist_eq]
    by_cases hw : w ∈ closedBall (P x0) r
    · have := move_little (fun s => ρ (w + s • u)) (fun s => F t (w + s • u)) (fun s => F t' (w + s • u)) {s | (w : V) + s • u ∈ ball x0 r} M (L * |t - t'|) c p
        (by have := C.wide; positivity) (by fun_prop) (line_support cs hu w) ((ct t).comp (by fun_prop)) ((ct t').comp (by fun_prop))
        (fun s hs => sub (subset_tsupport _ hs)) (fun s => hM _) (fun s hs s' hs' l => C.one_root ht hs hs' l)
        (fun s hs => by simpa [Real.dist_eq] using C.steady t t' _ _ ht ht' hs hs)
      refine this.trans (le_of_eq ?_)
      simp only [bound, indicator_of_mem hw]; ring
    · have z : ∀ s : ℝ, ρ (w + s • u) = 0 := by
        intro s; by_contra q
        have h := sub (subset_tsupport _ q)
        apply hw
        have l := (Across u).lipschitzWith_orthogonalProjectionOnto.dist_le_mul ((w : V) + s • u) x0
        have e : (Across u).orthogonalProjectionOnto ((w : V) + s • u) = w := by simp [pu]
        rw [e] at l; rw [mem_closedBall]; exact l.trans (by simpa using (mem_ball.1 h).le)
      have : ∀ t, ψ t w = 0 := fun t => by simp [ψ, z, indicator]
      rw [this, this]; simp; positivity
  have ib : Integrable bound := (integrable_indicator_iff isClosed_closedBall.measurableSet).2 (integrableOn_const (isCompact_closedBall _ _).measure_ne_top)
  obtain ⟨iD, main⟩ := hasDerivAt_integral_of_dominated_loc_of_lip (F := ψ) (F' := D) (x₀ := t0) (bound := bound) (s := ball t0 r) (ball_mem_nhds t0 r0)
    (Eventually.of_forall mψ) (intP t0).integral_prod_left mD (Eventually.of_forall lip) ib dψ
  -- back from the shadow to the skin
  have GS : G '' S ⊆ {x | F t0 x = 0} := by rintro _ ⟨w, hw, rfl⟩; exact (hγ w hw.1).2
  have mGS : MeasurableSet (G '' S) := mS.image_of_continuousOn_injOn (fun w hw => (dG w hw).continuousAt.continuousWithinAt) injG.injOn
  let Q := {w | w ∈ N ∧ DifferentiableAt ℝ G w}
  have Q0 : μHE[finrank ℝ (Across u)] (G '' Q) = 0 := by
    have z : μH[(finrank ℝ (Across u) : ℕ)] Q = 0 := by
      have : μHE[finrank ℝ (Across u)] Q = 0 := by rw [InnerProductSpace.euclideanHausdorffMeasure_eq_volume]; exact measure_mono_null (fun w h => h.1) N0
      rw [Measure.euclideanHausdorffMeasure_def, Measure.smul_apply, ENNReal.smul_def, smul_eq_mul, mul_eq_zero] at this
      exact this.resolve_left (by simpa using Measure.addHaarScalarFactor_volume_hausdorffMeasure_ne_zero _)
    have := DifferentiableOn.hausdorffMeasure_image_eq_zero (f := G) (t := Q) (d := (finrank ℝ (Across u) : ℕ)) (fun w hw => hw.2.differentiableWithinAt) (Nat.cast_nonneg _) z
    rw [Measure.euclideanHausdorffMeasure_def, Measure.smul_apply]; simp at this ⊢; right; exact this
  have rest : ∀ᵐ x ∂μHE[finrank ℝ (Across u)], x ∈ {x | F t0 x = 0} \ G '' S → ρ x * speed F t0 x = 0 := by
    filter_upwards [measure_eq_zero_iff_ae_notMem.1 bad0, measure_eq_zero_iff_ae_notMem.1 Q0] with x h1 h2 ⟨hx, hn⟩
    by_cases zr : ρ x = 0
    · rw [zr, zero_mul]
    exfalso
    obtain ⟨wZ, e⟩ := onG x (sub (subset_tsupport _ zr)) hx
    have dx : DifferentiableAt ℝ (fun p : ℝ × V => F p.1 p.2) (t0, x) := by by_contra q; exact h1 ⟨hx, q⟩
    by_cases hN : P x ∈ N
    · exact h2 ⟨P x, ⟨hN, (rateG _ wZ (by rw [e]; exact dx)).2.1.differentiableAt⟩, e⟩
    · exact hn ⟨P x, ⟨wZ, hN⟩, e⟩
  have iS : IntegrableOn (fun w => (fderiv ℝ G w : Across u →ₗ[ℝ] V).normDet * (ρ (G w) * speed F t0 (G w))) S := (integrable_indicator_iff mS).1 iD
  have iGS := (face_integrable mS dG injG.injOn rk fun x => ρ x * speed F t0 x).2 iS
  refine ⟨iGS.of_ae_sdiff_eq_zero skinM.nullMeasurableSet rest, ?_⟩
  rw [setIntegral_eq_of_subset_of_ae_sdiff_eq_zero skinM.nullMeasurableSet GS rest, face_integral mS dG injG.injOn rk fun x => ρ x * speed F t0 x]
  rw [integral_indicator mS] at main
  refine main.congr_of_eventuallyEq (Eventually.of_forall fun t => asψ t)
end

/-! ## All of the skin -/
/-- **The rate of what a shape holds is what its skin sweeps over.** `m` is what each bit of space counts: one for a volume, a density for a
mass, a density times a place for a balance. The shape is where `F t` is not above zero. Wherever `F` is zero it has to rise in some direction,
which it does at a sharp edge as well, and the places where it has no slope of its own may not fill an area of the skin. -/
theorem amount_rate {F : ℝ → V → ℝ} {t0 : ℝ} {n : ℕ} (hn : finrank ℝ V = n + 1) (cont : Continuous fun p : ℝ × V => F p.1 p.2) {R : ℝ}
    (bounded : ∀ᶠ t in 𝓝 t0, ∀ x, F t x ≤ 0 → ‖x‖ ≤ R) (climbs : ∀ x, F t0 x = 0 → Climbs F t0 x)
    (smooth : ∀ᵐ x ∂μHE[n].restrict {x | F t0 x = 0}, DifferentiableAt ℝ (fun p : ℝ × V => F p.1 p.2) (t0, x)) {m : V → ℝ} (hm : Continuous m) :
    IntegrableOn (fun x => m x * speed F t0 x) {x | F t0 x = 0} μHE[n] ∧
    HasDerivAt (fun t => ∫ x in {x | F t x ≤ 0}, m x) (∫ x in {x | F t0 x = 0}, m x * speed F t0 x ∂μHE[n]) t0 := by
  have ct : ∀ t, Continuous (F t) := fun t => cont.comp (continuous_const.prodMk continuous_id)
  have mS : ∀ t, MeasurableSet {x | F t x ≤ 0} := fun t => (isClosed_le (ct t) continuous_const).measurableSet
  have cskin : IsCompact {x | F t0 x = 0} := by
    refine (isCompact_closedBall (0:V) R).of_isClosed_subset (isClosed_eq (ct t0) continuous_const) fun x hx => ?_
    rw [mem_closedBall, dist_zero_right]; exact bounded.self_of_nhds x (le_of_eq hx)
  choose! u c L r C using climbs
  obtain ⟨T, hT, cover⟩ := cskin.elim_nhds_subcover (fun x => ball x (r x)) fun x hx => ball_mem_nhds x (C x hx).room
  let e := T.equivFin
  let b : Fin T.card → V := fun i => (e.symm i : V)
  have hb : ∀ i, F t0 (b i) = 0 := fun i => hT _ (e.symm i).2
  have cover' : {x | F t0 x = 0} ⊆ ⋃ i, ball (b i) (r (b i)) := by
    intro x hx
    obtain ⟨y, hy, h⟩ := mem_iUnion₂.1 (cover hx)
    exact mem_iUnion.2 ⟨e ⟨y, hy⟩, by simpa [b] using h⟩
  obtain ⟨δ, hδ, thick⟩ := cskin.exists_cthickening_subset_open (isOpen_iUnion fun i => isOpen_ball) cover'
  obtain ⟨f, f1, f2, f3, f4⟩ := exists_continuous_sum_one_of_isOpen_isCompact (fun i => isOpen_ball (x := b i) (ε := r (b i))) cskin.cthickening thick
  -- away from the skin nothing changes for a while
  have still := sign_stays cont (K := closedBall (0:V) R \ thickening δ {x | F t0 x = 0}) ((isCompact_closedBall _ _).diff isOpen_thickening)
    fun x hx z => hx.2 (self_subset_thickening hδ _ z)
  let g : V → ℝ := fun x => (1 - ∑ i, f i x) * m x
  have cg : Continuous g := by fun_prop
  have g0 : ∀ x ∈ thickening δ {x | F t0 x = 0}, g x = 0 := by
    intro x hx
    have := f2 (thickening_subset_cthickening _ _ hx)
    simp only [Finset.sum_apply, Pi.one_apply] at this
    simp [g, this]
  have part : ∀ i, IntegrableOn (fun x => (f i x * m x) * speed F t0 x) {x | F t0 x = 0} μHE[n] ∧
      HasDerivAt (fun t => ∫ x, {x | F t x ≤ 0}.indicator (fun x => f i x * m x) x) (∫ x in {x | F t0 x = 0}, (f i x * m x) * speed F t0 x ∂μHE[n]) t0 := by
    intro i
    have C := C (b i) (hb i)
    have rk : finrank ℝ (Across (u (b i))) = n := across_rank C.unit hn
    have := C.local_rate cont (ρ := fun x => f i x * m x) (by fun_prop) (f4 i).mul_right ((closure_mono fun x hx => left_ne_zero_of_mul hx).trans (f1 i)) (by rw [rk]; exact smooth)
    rwa [rk] at this
  have bdd : ∀ {t}, (∀ x, F t x ≤ 0 → ‖x‖ ≤ R) → volume {x | F t x ≤ 0} ≠ ⊤ := fun h =>
    ne_top_of_le_ne_top (isCompact_closedBall (0:V) R).measure_ne_top (measure_mono fun x hx => by rw [mem_closedBall, dist_zero_right]; exact h x hx)
  have onB : ∀ {t}, (∀ x, F t x ≤ 0 → ‖x‖ ≤ R) → ∀ {h : V → ℝ}, Continuous h → Integrable ({x | F t x ≤ 0}.indicator h) := fun hb h hh =>
    ((hh.continuousOn.integrableOn_compact (isCompact_closedBall (0:V) R)).mono_set fun x hx => by rw [mem_closedBall, dist_zero_right]; exact hb x hx).integrable_indicator (mS _)
  have sum : ∀ᶠ t in 𝓝 t0, ∫ x in {x | F t x ≤ 0}, m x = (∫ x, {x | F t0 x ≤ 0}.indicator g x) + ∑ i, ∫ x, {x | F t x ≤ 0}.indicator (fun x => f i x * m x) x := by
    filter_upwards [bounded, still] with t hb hs
    have e1 : ∀ x, {x | F t0 x ≤ 0}.indicator g x = {x | F t x ≤ 0}.indicator g x := by
      intro x
      by_cases z : g x = 0
      · simp [indicator, z]
      have nt : x ∉ thickening δ {x | F t0 x = 0} := fun h => z (g0 x h)
      by_cases inb : x ∈ closedBall (0:V) R
      · simp only [indicator, mem_ofPred_eq, hs x ⟨inb, nt⟩]
      · have q : ∀ {t}, (∀ x, F t x ≤ 0 → ‖x‖ ≤ R) → ¬ F t x ≤ 0 := fun h k => inb (by rw [mem_closedBall, dist_zero_right]; exact h x k)
        simp [indicator, q hb, q bounded.self_of_nhds]
    rw [integral_congr_ae (Eventually.of_forall e1), ← integral_finsetSum _ fun i _ => onB hb (by fun_prop), ← integral_add (onB hb cg) (integrable_finsetSum _ fun i _ => onB hb (by fun_prop)),
      ← integral_indicator (mS t)]
    refine integral_congr_ae (Eventually.of_forall fun x => ?_)
    by_cases h : F t x ≤ 0
    · simp only [indicator, mem_ofPred_eq, h, ite_true, g, ← Finset.sum_mul]; ring
    · simp [indicator, h]
  have one : ∀ x ∈ {x | F t0 x = 0}, ∑ i, (f i x * m x) * speed F t0 x = m x * speed F t0 x := by
    intro x hx
    have := f2 (self_subset_cthickening _ hx)
    simp only [Finset.sum_apply, Pi.one_apply] at this
    rw [← Finset.sum_mul, ← Finset.sum_mul, this, one_mul]
  have ms0 : MeasurableSet {x | F t0 x = 0} := cskin.isClosed.measurableSet
  constructor
  · exact (integrable_finsetSum _ fun i _ => (part i).1).congr ((ae_restrict_iff' ms0).2 (Eventually.of_forall one))
  · have d := (HasDerivAt.fun_sum fun i (_ : i ∈ Finset.univ) => (part i).2).const_add (∫ x, {x | F t0 x ≤ 0}.indicator g x)
    rw [← integral_finsetSum _ fun i _ => (part i).1, setIntegral_congr_fun ms0 one] at d
    exact d.congr_of_eventuallyEq sum
/-- **The rate of a volume is the speed of its skin**, added up over the skin. -/
theorem volume_rate {F : ℝ → V → ℝ} {t0 : ℝ} {n : ℕ} (hn : finrank ℝ V = n + 1) (cont : Continuous fun p : ℝ × V => F p.1 p.2) {R : ℝ}
    (bounded : ∀ᶠ t in 𝓝 t0, ∀ x, F t x ≤ 0 → ‖x‖ ≤ R) (climbs : ∀ x, F t0 x = 0 → Climbs F t0 x)
    (smooth : ∀ᵐ x ∂μHE[n].restrict {x | F t0 x = 0}, DifferentiableAt ℝ (fun p : ℝ × V => F p.1 p.2) (t0, x)) :
    HasDerivAt (fun t => (volume {x | F t x ≤ 0}).toReal) (∫ x in {x | F t0 x = 0}, speed F t0 x ∂μHE[n]) t0 := by
  have := (amount_rate hn cont bounded climbs smooth (m := fun _ => 1) continuous_const).2
  simpa [Measure.real] using this

/-- Where a function has a slope of its own that is not zero, it rises in some direction. -/
theorem smooth_climbs {F : ℝ → V → ℝ} {t0 : ℝ} {x0 : V} (h : ContDiffAt ℝ 1 (fun p : ℝ × V => F p.1 p.2) (t0, x0)) (nz : fderiv ℝ (F t0) x0 ≠ 0) : Climbs F t0 x0 := by
  have st := h.hasStrictFDerivAt one_ne_zero
  set F' := fderiv ℝ (fun p : ℝ × V => F p.1 p.2) (t0, x0)
  have hx : fderiv ℝ (F t0) x0 = F'.comp (ContinuousLinearMap.inr ℝ ℝ V) :=
    (HasFDerivAt.comp x0 (g := fun p : ℝ × V => F p.1 p.2) st.hasFDerivAt (hasFDerivAt_prodMk_right t0 x0)).fderiv
  obtain ⟨v, hv⟩ : ∃ v, F' (0, v) ≠ 0 := by
    by_contra q; push Not at q
    exact nz (by rw [hx]; ext v; simpa using q v)
  have v0 : v ≠ 0 := by rintro rfl; exact hv (by rw [Prod.mk_zero_zero, map_zero])
  -- a step of length one, uphill
  obtain ⟨w, hw, up⟩ : ∃ w : V, ‖w‖ = 1 ∧ 0 < F' (0, w) := by
    have go : ∀ v : V, 0 < F' (0, v) → ∃ w : V, ‖w‖ = 1 ∧ 0 < F' (0, w) := by
      intro v hv
      have v0 : v ≠ 0 := by rintro rfl; rw [Prod.mk_zero_zero, map_zero] at hv; exact lt_irrefl _ hv
      refine ⟨‖v‖⁻¹ • v, norm_smul_inv_norm v0, ?_⟩
      have : ((0:ℝ), ‖v‖⁻¹ • v) = ‖v‖⁻¹ • (0, v) := by simp
      rw [this, map_smul]; exact mul_pos (inv_pos.2 (norm_pos_iff.2 v0)) hv
    rcases lt_or_gt_of_ne hv with q | q
    · refine go (-v) ?_
      have : ((0:ℝ), -v) = -(0, v) := by simp
      rw [this, map_neg]; linarith
    · exact go v q
  obtain ⟨s, hs, near⟩ := Metric.mem_nhds_iff.1 ((hasStrictFDerivAt_iff_isLittleO.1 st).bound (half_pos up))
  have pt : ∀ t x, |t - t0| < s → x ∈ ball x0 s → ((t, x) : ℝ × V) ∈ ball (t0, x0) s := fun t x a b => by
    rw [← ball_prod_same]; exact ⟨by rwa [mem_ball, Real.dist_eq], b⟩
  have key : ∀ p ∈ ball (t0, x0) s, ∀ q ∈ ball (t0, x0) s, |F p.1 p.2 - F q.1 q.2 - F' (p - q)| ≤ F' (0, w) / 2 * ‖p - q‖ := by
    intro p hp q hq
    exact near (show (p, q) ∈ ball ((t0, x0), (t0, x0)) s by rw [← ball_prod_same]; exact ⟨hp, hq⟩)
  refine ⟨w, F' (0, w) / 2, ‖F'‖ + F' (0, w) / 2, s, hw, half_pos up, by positivity, hs, ?_, ?_⟩
  · intro t t' x y ht ht' hx hy
    have k := key _ (pt t x ht hx) _ (pt t' y ht' hy)
    have o := F'.le_opNorm ((t, x) - (t', y))
    have nn : ‖((t, x) - (t', y) : ℝ × V)‖ ≤ |t - t'| + ‖x - y‖ := by
      rw [Prod.mk_sub_mk, Prod.norm_def]; exact max_le (by rw [Real.norm_eq_abs]; linarith [norm_nonneg (x - y)]) (by linarith [abs_nonneg (t - t')])
    have := abs_sub_abs_le_abs_sub (F t x - F t' y) (F' ((t, x) - (t', y)))
    rw [Real.norm_eq_abs] at o
    calc _ ≤ (‖F'‖ + F' (0, w) / 2) * ‖((t, x) - (t', y) : ℝ × V)‖ := by simp only at k; linarith
      _ ≤ (‖F'‖ + F' (0, w) / 2) * (|t - t'| + ‖x - y‖) := by gcongr
  · intro t x τ ht hx hτ hy
    have k := (abs_le.1 (key _ (pt t _ ht hy) _ (pt t x ht hx))).1
    have e : ((t, x + τ • w) - (t, x) : ℝ × V) = τ • (0, w) := by simp
    rw [e, map_smul, norm_smul, Prod.norm_def, smul_eq_mul, Real.norm_eq_abs, abs_of_nonneg hτ] at k
    simp only [norm_zero, hw, zero_le_one, max_eq_right] at k
    linarith
/-- The same for a shape whose function has a slope everywhere: only its slope on the skin may not be zero. -/
theorem smooth_volume_rate {F : ℝ → V → ℝ} {t0 : ℝ} {n : ℕ} (hn : finrank ℝ V = n + 1) (cd : ContDiff ℝ 1 fun p : ℝ × V => F p.1 p.2) {R : ℝ}
    (bounded : ∀ᶠ t in 𝓝 t0, ∀ x, F t x ≤ 0 → ‖x‖ ≤ R) (nz : ∀ x, F t0 x = 0 → fderiv ℝ (F t0) x ≠ 0) :
    HasDerivAt (fun t => (volume {x | F t x ≤ 0}).toReal) (∫ x in {x | F t0 x = 0}, speed F t0 x ∂μHE[n]) t0 :=
  volume_rate hn cd.continuous bounded (fun x hx => smooth_climbs cd.contDiffAt (nz x hx)) (Eventually.of_forall fun _ => (cd.differentiable one_ne_zero).differentiableAt)
end Geo

#print axioms Geo.move_little
#print axioms Geo.root_rate
#print axioms Geo.Climb.one_root
#print axioms Geo.Climb.root_eq
#print axioms Geo.Climb.root_near
#print axioms Geo.Climb.line_rate
#print axioms Geo.line_support
#print axioms Geo.sign_stays
#print axioms Geo.Climb.local_rate
#print axioms Geo.amount_rate
#print axioms Geo.volume_rate
#print axioms Geo.smooth_climbs
#print axioms Geo.smooth_volume_rate
