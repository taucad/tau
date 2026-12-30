import Mathlib.Analysis.Calculus.FDeriv.Norm
import Mathlib.MeasureTheory.Measure.Lebesgue.VolumeOfBalls
import Mathlib.Analysis.Normed.Module.Connected
import RealRate
import RealStructure
import RealSpace
import RealVolume
/-! The two theorems about the formulas that the checkers read, and cases with known answers. -/
namespace Geo
open MeasureTheory Module Metric Set Filter
open scoped NNReal ENNReal Topology

/-! ## A formula never jumps -/
theorem lesser_real (a b : ℝ) : lesser a b = min a b := by unfold lesser; split <;> simp_all [le_of_lt]
theorem greater_real (a b : ℝ) : greater a b = max a b := by unfold greater; split <;> simp_all [le_of_lt]
/-- However a formula is made, its value changes by at most `L` times what its axes change by. -/
theorem formula_steady (e : E) : ∃ L : ℝ, 0 ≤ L ∧ ∀ (p q : Nat → ℝ) (d : ℝ), (∀ j, |p j - q j| ≤ d) → |e.eval p - e.eval q| ≤ L * d := by
  induction e with
  | ax i => exact ⟨1, zero_le_one, fun p q d h => by rw [one_mul]; exact h i⟩
  | c k => exact ⟨0, le_rfl, fun p q d h => by simp [E.eval]⟩
  | add a b ha hb =>
    obtain ⟨A, A0, hA⟩ := ha; obtain ⟨B, B0, hB⟩ := hb
    refine ⟨A + B, by positivity, fun p q d h => ?_⟩
    have := abs_add_le (a.eval p - a.eval q) (b.eval p - b.eval q)
    simp only [E.eval]; rw [add_sub_add_comm, add_mul]; linarith [hA p q d h, hB p q d h]
  | sub a b ha hb =>
    obtain ⟨A, A0, hA⟩ := ha; obtain ⟨B, B0, hB⟩ := hb
    refine ⟨A + B, by positivity, fun p q d h => ?_⟩
    have := abs_sub (a.eval p - a.eval q) (b.eval p - b.eval q)
    simp only [E.eval]; rw [sub_sub_sub_comm, add_mul]; linarith [hA p q d h, hB p q d h]
  | min a b ha hb =>
    obtain ⟨A, A0, hA⟩ := ha; obtain ⟨B, B0, hB⟩ := hb
    refine ⟨A + B, by positivity, fun p q d h => ?_⟩
    have d0 := (abs_nonneg _).trans (h 0)
    simp only [E.eval, lesser_real]
    refine (abs_min_sub_min_le_max _ _ _ _).trans (max_le ((hA p q d h).trans ?_) ((hB p q d h).trans ?_)) <;> nlinarith [mul_nonneg A0 d0, mul_nonneg B0 d0]
  | max a b ha hb =>
    obtain ⟨A, A0, hA⟩ := ha; obtain ⟨B, B0, hB⟩ := hb
    refine ⟨A + B, by positivity, fun p q d h => ?_⟩
    have d0 := (abs_nonneg _).trans (h 0)
    simp only [E.eval, greater_real]
    refine (abs_max_sub_max_le_max _ _ _ _).trans (max_le ((hA p q d h).trans ?_) ((hB p q d h).trans ?_)) <;> nlinarith [mul_nonneg A0 d0, mul_nonneg B0 d0]
  | hyp a b ha hb =>
    obtain ⟨A, A0, hA⟩ := ha; obtain ⟨B, B0, hB⟩ := hb
    refine ⟨A + B, by positivity, fun p q d h => ?_⟩
    have d0 := (abs_nonneg _).trans (h 0)
    have k := hyp_lipschitz (a.eval p) (b.eval p) (a.eval q) (b.eval q)
    simp only [E.eval]
    refine abs_le_of_sq_le_sq ?_ (by positivity)
    have h1 := abs_le.1 (hA p q d h); have h2 := abs_le.1 (hB p q d h)
    have s1 : (a.eval p - a.eval q) ^ 2 ≤ (A * d) ^ 2 := sq_le_sq' h1.1 h1.2
    have s2 : (b.eval p - b.eval q) ^ 2 ≤ (B * d) ^ 2 := sq_le_sq' h2.1 h2.2
    nlinarith [mul_nonneg (mul_nonneg A0 d0) (mul_nonneg B0 d0)]

/-- What a formula is worth at a point of space, with its settings at `s`. -/
noncomputable def E.value (e : E) (s : Nat → ℝ) (x : E3) : ℝ := e.eval (glue (ofE x) s)
theorem side_le (x y : E3) (i : Fin 3) : |x i - y i| ≤ ‖x - y‖ := by simpa using PiLp.norm_apply_le (x - y) i
theorem value_steady (e : E) : ∃ L : ℝ, 0 ≤ L ∧ ∀ (s s' : Nat → ℝ) (x y : E3) (d : ℝ), (∀ j, 3 ≤ j → |s j - s' j| ≤ d) → 0 ≤ d →
    |e.value s x - e.value s' y| ≤ L * (d + ‖x - y‖) := by
  obtain ⟨L, L0, h⟩ := formula_steady e
  refine ⟨L, L0, fun s s' x y d hs hd => h _ _ _ fun j => ?_⟩
  have n := norm_nonneg (x - y)
  match j with
  | 0 => exact (side_le x y 0).trans (by linarith)
  | 1 => exact (side_le x y 1).trans (by linarith)
  | 2 => exact (side_le x y 2).trans (by linarith)
  | j + 3 => exact (hs (j + 3) (by omega)).trans (by linarith)
/-- **The slope of a formula does not vanish at `x`**: along some `u` its value rises by at least `c` for each step, near `x` and for the settings
near `s` that are allowed. This is what a checker of bounds has to find for each piece of the skin. -/
def E.Slopes (e : E) (allowed : (Nat → ℝ) → Prop) (s : Nat → ℝ) (x : E3) : Prop := ∃ (u : E3) (c r : ℝ), ‖u‖ = 1 ∧ 0 < c ∧ 0 < r ∧
  ∀ s' y k, allowed s' → (∀ j, 3 ≤ j → |s' j - s j| < r) → y ∈ Metric.ball x r → 0 ≤ k → y + k • u ∈ Metric.ball x r → e.value s' y + c * k ≤ e.value s' (y + k • u)
theorem Slopes.climbs {e : E} {allowed : (Nat → ℝ) → Prop} {Q : Type*} [PseudoMetricSpace Q] {g : Q → Nat → ℝ} (ok : ∀ q, allowed (g q))
    (gd : ∀ q q' j, 3 ≤ j → |g q j - g q' j| ≤ Dist.dist q q') {q : Q} {x : E3} (h : e.Slopes allowed (g q) x) : Climbs (fun q => e.value (g q)) q x := by
  obtain ⟨u, c, r, hu, hc, hr, up⟩ := h
  obtain ⟨L, L0, st⟩ := value_steady e
  exact ⟨u, c, L, r, hu, hc, L0, hr, fun t t' x y _ _ _ _ => st _ _ x y _ (gd t t') _root_.dist_nonneg,
    fun t y k ht hy hk hz => up (g t) y k (ok t) (fun j hj => (gd t q j hj).trans_lt ht) hy hk hz⟩
theorem value_cont (e : E) {Q : Type*} [PseudoMetricSpace Q] {g : Q → Nat → ℝ} (gd : ∀ q q' j, 3 ≤ j → |g q j - g q' j| ≤ Dist.dist q q') :
    Continuous fun p : Q × E3 => e.value (g p.1) p.2 := by
  obtain ⟨L, L0, st⟩ := value_steady e
  refine (LipschitzWith.of_dist_le_mul (K := (L * 2).toNNReal) fun p q => ?_).continuous
  rw [Real.dist_eq, Real.coe_toNNReal _ (by positivity)]
  have h := st _ _ p.2 q.2 _ (gd p.1 q.1) _root_.dist_nonneg
  have h1 : Dist.dist p.1 q.1 ≤ Dist.dist p q := le_max_left _ _
  have h2 : ‖p.2 - q.2‖ ≤ Dist.dist p q := by rw [← dist_eq_norm]; exact le_max_right _ _
  calc _ ≤ _ := h
    _ ≤ L * (Dist.dist p q + Dist.dist p q) := by gcongr
    _ = _ := by ring

/-! ## Structure over a box of settings -/
/-- Settings within the box of a claim. Its first three axes are space. -/
def Allowed (w : Box) (s : Nat → ℝ) : Prop := ∀ i, 3 ≤ i → (w.at i).has (s i)
/-- **Over a whole box of sliders a formula keeps its structure**, if at every setting its solid lies in the box and its slope does not vanish on its skin. -/
theorem formula_structure (e : E) (w : Box) (ok : w.ok) (inside : ∀ s v, Allowed w s → e.space s v → ∀ i, i < 3 → (w.at i).has (v.at i))
    (slopes : ∀ s x, Allowed w s → e.value s x = 0 → e.Slopes (Allowed w) s x) (s s' : Nat → ℝ) (hs : Allowed w s) (hs' : Allowed w s') : Alike (e.value s) (e.value s') := by
  let Q := Icc (fun i : Fin w.size => ((w.at i).lo : ℝ)) (fun i => ((w.at i).hi : ℝ))
  let g : Q → Nat → ℝ := fun q j => if h : j < w.size then q.1 ⟨j, h⟩ else 0
  have out : ∀ j, ¬ j < w.size → w.at j = ⟨0, 0⟩ := by
    intro j hj; unfold Box.at; simp [Array.getD_eq_getD_getElem?, Array.getElem?_eq_none (not_lt.1 hj)]
  have ga : ∀ q, Allowed w (g q) := by
    intro q i _
    by_cases h : i < w.size
    · simp only [g, h, dite_true]; exact ⟨q.2.1 ⟨i, h⟩, q.2.2 ⟨i, h⟩⟩
    · rw [out i h]; simp [g, h, I.has]
  have gd : ∀ q q' j, 3 ≤ j → |g q j - g q' j| ≤ Dist.dist q q' := by
    intro q q' j _
    by_cases h : j < w.size
    · simp only [g, h, dite_true]; exact dist_le_pi_dist q.1 q'.1 ⟨j, h⟩
    · simp [g, h]
  have : PreconnectedSpace Q := isPreconnected_iff_preconnectedSpace.1 (convex_Icc _ _).isPreconnected
  -- a point of `Q` for each of the two
  have pt : ∀ s, Allowed w s → ∃ q : Q, ∀ x, e.value (g q) x = e.value s x := by
    intro s hs
    refine ⟨⟨fun i => if 3 ≤ (i : Nat) then s i else (w.at i).lo, fun i => ?_, fun i => ?_⟩, fun x => ?_⟩
    · show ((w.at i).lo : ℝ) ≤ if 3 ≤ (i : Nat) then s i else (w.at i).lo
      split
      · rename_i h; exact (hs i h).1
      · exact le_rfl
    · show (if 3 ≤ (i : Nat) then s i else ((w.at i).lo : ℝ)) ≤ (w.at i).hi
      split
      · rename_i h; exact (hs i h).2
      · exact Int.cast_le.2 (ok.2 i)
    · unfold E.value; congr 1; funext j
      match j with
      | 0 | 1 | 2 => rfl
      | j + 3 =>
        show g _ (j + 3) = s (j + 3)
        by_cases h : j + 3 < w.size
        · simp [g, h]
        · have := hs (j + 3) (by omega); rw [out _ h] at this; simp only [I.has, Int.cast_zero] at this
          simp only [g, h, dite_false]; exact le_antisymm this.1 this.2
  obtain ⟨q, hq⟩ := pt s hs; obtain ⟨q', hq'⟩ := pt s' hs'
  let R : ℝ := ∑ i : Fin 3, max |((w.at i).lo : ℝ)| |((w.at i).hi : ℝ)|
  have bd : ∀ q : Q, ∀ x, e.value (g q) x ≤ 0 → ‖x‖ ≤ R := by
    intro q x hx
    have h := inside (g q) (ofE x) (ga q) hx
    have each : ∀ i : Fin 3, |x i| ≤ max |((w.at i).lo : ℝ)| |((w.at i).hi : ℝ)| := by
      intro i
      have : (w.at i).has (x i) := by fin_cases i <;> [exact h 0 (by omega); exact h 1 (by omega); exact h 2 (by omega)]
      exact abs_le_max_abs_abs this.1 this.2
    have e : x = ∑ i : Fin 3, EuclideanSpace.single i (x i) := by
      ext j; simp [Finset.sum_apply, Pi.single_apply]
    have tri := norm_sum_le Finset.univ fun i : Fin 3 => EuclideanSpace.single i (x i)
    rw [← e] at tri
    calc ‖x‖ ≤ ∑ i : Fin 3, ‖EuclideanSpace.single i (x i)‖ := tri
      _ ≤ R := Finset.sum_le_sum fun i _ => by simpa using each i
  have main := structure_stays (F := fun q : Q => e.value (g q)) (value_cont e gd) (fun q => ⟨R, Eventually.of_forall fun q => bd q⟩)
    (fun q x hx => Slopes.climbs ga gd (slopes (g q) x (ga q) hx)) q q'
  rwa [funext hq, funext hq'] at main

/-! ## Rate of the volume the checkers bound -/
theorem vol_space (S : V ℝ → Prop) : vol S = (MeasureTheory.volume {x : E3 | S (ofE x)}).toReal := by
  have m := (EuclideanSpace.volume_preserving_symm_measurableEquiv_toLp (Fin 3)).measure_preimage_equiv {v | S (pt v)}
  unfold vol; rw [← m]; rfl
/-- **Turning one slider, the volume of a formula changes as fast as its skin moves**, added up over the skin. -/
theorem formula_rate (e : E) (i : Nat) (s : Nat → ℝ) (t0 : ℝ) {R : ℝ} (inside : ∀ᶠ t in 𝓝 t0, ∀ x, e.space (put s i t) (ofE x) → ‖x‖ ≤ R)
    (slopes : ∀ x, e.value (put s i t0) x = 0 → e.Slopes (fun s' => ∃ t, s' = put s i t) (put s i t0) x)
    (smooth : ∀ᵐ x ∂μHE[2].restrict {x | e.value (put s i t0) x = 0}, DifferentiableAt ℝ (fun p : ℝ × E3 => e.value (put s i p.1) p.2) (t0, x)) :
    HasDerivAt (fun t => vol (e.space (put s i t))) (∫ x in {x | e.value (put s i t0) x = 0}, speed (fun t => e.value (put s i t)) t0 x ∂μHE[2]) t0 := by
  have gd : ∀ t t' j, 3 ≤ j → |put s i t j - put s i t' j| ≤ Dist.dist t t' := by
    intro t t' j _; unfold put; split
    · rw [Real.dist_eq]
    · simp
  have := volume_rate (F := fun t => e.value (put s i t)) (t0 := t0) (n := 2) (by simp) (value_cont e gd) inside
    (fun x hx => Slopes.climbs (fun t => ⟨t, rfl⟩) gd (slopes x hx)) smooth
  refine this.congr_of_eventuallyEq (Eventually.of_forall fun t => vol_space _)

/-! ## Cases with a known answer -/
/-- The slope of the distance from the middle is one. -/
theorem dist_slope {x : E3} (h : x ≠ 0) (t : ℝ) : ‖fderiv ℝ (fun y : E3 => ‖y‖ - t) x‖ = 1 := by
  have d : DifferentiableAt ℝ (fun y : E3 => ‖y‖) x := (contDiffAt_norm ℝ h).differentiableAt one_ne_zero
  rw [fderiv_sub_const]
  exact norm_fderiv_norm d
/-- **A known answer**: a ball's volume grows as fast as its skin is large, so a sphere of radius `r` has an area of `4 π r²`. -/
theorem sphere_area {r : ℝ} (hr : 0 < r) : (μHE[2] (sphere (0 : E3) r)).toReal = 4 * Real.pi * r ^ 2 := by
  have cont : Continuous fun p : ℝ × E3 => ‖p.2‖ - p.1 := by fun_prop
  have skin : {x : E3 | ‖x‖ - r = 0} = sphere 0 r := by ext x; simp [sub_eq_zero]
  have nz : ∀ x : E3, ‖x‖ - r = 0 → x ≠ 0 := by rintro x h rfl; rw [norm_zero] at h; linarith
  have cd : ∀ x : E3, x ≠ 0 → ContDiffAt ℝ 1 (fun p : ℝ × E3 => ‖p.2‖ - p.1) (r, x) := fun x h => (contDiffAt_snd.norm ℝ h).sub contDiffAt_fst
  have rate := volume_rate (F := fun t x => ‖x‖ - t) (t0 := r) (n := 2) (R := r + 1) (by simp) cont
    (by filter_upwards [gt_mem_nhds (show r < r + 1 by linarith)] with t ht x hx; linarith)
    (fun x hx => smooth_climbs (cd x (nz x hx)) (by intro z; have := dist_slope (nz x hx) r; rw [z, norm_zero] at this; exact zero_ne_one this))
    ((ae_restrict_iff' (by rw [skin]; exact isClosed_sphere.measurableSet)).2 (Eventually.of_forall fun x hx => (cd x (nz x hx)).differentiableAt one_ne_zero))
  have sp : ∀ x ∈ {x : E3 | ‖x‖ - r = 0}, speed (fun t x => ‖x‖ - t) r x = 1 := by
    intro x hx
    have : deriv (fun τ : ℝ => ‖x‖ - τ) r = -1 := by simp
    rw [speed, dist_slope (nz x hx) r, this]; norm_num
  rw [setIntegral_congr_fun (by rw [skin]; exact isClosed_sphere.measurableSet) sp, skin, setIntegral_const, smul_eq_mul, mul_one] at rate
  have known : HasDerivAt (fun t : ℝ => (MeasureTheory.volume {x : E3 | ‖x‖ - t ≤ 0}).toReal) (4 * Real.pi * r ^ 2) r := by
    have e : (fun t : ℝ => (MeasureTheory.volume {x : E3 | ‖x‖ - t ≤ 0}).toReal) =ᶠ[𝓝 r] fun t => t ^ 3 * (Real.pi * 4 / 3) := by
      filter_upwards [lt_mem_nhds hr] with t ht
      have : {x : E3 | ‖x‖ - t ≤ 0} = closedBall 0 t := by ext x; simp
      rw [this, EuclideanSpace.volume_closedBall_fin_three, ENNReal.toReal_mul, ENNReal.toReal_pow, ENNReal.toReal_ofReal ht.le, ENNReal.toReal_ofReal (by positivity)]
    have d := (hasDerivAt_pow 3 r).mul_const (Real.pi * 4 / 3)
    refine (d.congr_deriv ?_).congr_of_eventuallyEq e
    norm_num; ring
  exact rate.unique known
/-- The outside of a ball is one piece. -/
theorem outside_joined (rank : 1 < Module.rank ℝ E3) (r : ℝ) : IsPreconnected (closedBall (0 : E3) r)ᶜ := by
  have c := (isConnected_compl_singleton_of_one_lt_rank rank (0 : E3)).isPreconnected
  let R := max r 0
  have R0 : 0 ≤ R := le_max_right _ _
  by_cases neg : r < 0
  · rw [closedBall_eq_empty.2 neg, compl_empty]; exact isPreconnected_univ
  have rR : R = r := max_eq_left (not_lt.1 neg)
  have im : (closedBall (0 : E3) r)ᶜ = (fun x : E3 => ((‖x‖ + R) / ‖x‖) • x) '' {0}ᶜ := by
    ext y
    simp only [mem_compl_iff, mem_closedBall, dist_zero_right, not_le, mem_image, mem_singleton_iff]
    constructor
    · intro h
      have y0 : 0 < ‖y‖ := by linarith
      have k : 0 < (‖y‖ - r) / ‖y‖ := div_pos (by linarith) y0
      have n : ‖((‖y‖ - r) / ‖y‖) • y‖ = ‖y‖ - r := by rw [norm_smul, Real.norm_eq_abs, abs_of_pos k, div_mul_cancel₀ _ y0.ne']
      refine ⟨((‖y‖ - r) / ‖y‖) • y, smul_ne_zero k.ne' (norm_pos_iff.1 y0), ?_⟩
      have d : ‖y‖ - r ≠ 0 := by linarith
      rw [n, smul_smul, rR]
      have : (‖y‖ - r + r) / (‖y‖ - r) * ((‖y‖ - r) / ‖y‖) = 1 := by field_simp; ring
      rw [this, one_smul]
    · rintro ⟨x, hx, rfl⟩
      have x0 := norm_pos_iff.2 hx
      rw [norm_smul, Real.norm_eq_abs, abs_of_pos (by positivity), div_mul_cancel₀ _ x0.ne', rR]; linarith
  rw [im]
  exact c.image _ (ContinuousOn.smul (ContinuousOn.div (by fun_prop) (by fun_prop) fun x hx => norm_ne_zero_iff.2 hx) continuousOn_id)
/-- A ball of radius 2 with a hollow of radius `t` in it. -/
noncomputable def hollow (t : ℝ) (x : E3) : ℝ := max (‖x‖ - 2) (t - ‖x‖)
/-- **A false neighbour**: where the slope does vanish, a hollow can open. At `t = -1` there is none and at `t = 1` there is one, and the two are not alike.
Between them, at `t = 0`, the middle is on the skin and there the function rises in no direction. -/
theorem hollow_opens : ¬ Alike (hollow (-1)) (hollow 1) ∧ ¬ Climbs hollow 0 (0 : E3) := by
  constructor
  · intro a
    obtain ⟨_, ⟨k⟩⟩ := a.solids
    have rank : 1 < Module.rank ℝ E3 := by rw [← Module.finrank_eq_rank, finrank_euclideanSpace_fin]; norm_num
    have full : {x : E3 | ¬ hollow (-1) x ≤ 0} = (closedBall 0 2)ᶜ := by
      ext x; have := norm_nonneg x
      simp only [hollow, mem_ofPred_eq, max_le_iff, not_and_or, not_le, mem_compl_iff, mem_closedBall, dist_zero_right]
      constructor
      · rintro (h | h) <;> linarith
      · intro h; left; linarith
    have c1 : PreconnectedSpace {x : E3 // ¬ hollow (-1) x ≤ 0} := by
      have := outside_joined rank 2
      rw [← full] at this; exact isPreconnected_iff_preconnectedSpace.1 this
    have c2 : IsPreconnected {x : E3 | ¬ hollow 1 x ≤ 0} := by
      have : PreconnectedSpace {x : E3 // ¬ hollow 1 x ≤ 0} := k.surjective.denseRange.preconnectedSpace k.continuous
      exact isPreconnected_iff_preconnectedSpace.2 this
    let y : E3 := EuclideanSpace.single 0 3
    have ny : ‖y‖ = 3 := by simp [y]
    obtain ⟨z, hz, h1, h2⟩ := c2 (Metric.ball 0 1) (closedBall 0 2)ᶜ isOpen_ball isClosed_closedBall.isOpen_compl (by
        intro x hx
        simp only [hollow, mem_ofPred_eq, max_le_iff, not_and_or, not_le] at hx
        rcases hx with h | h
        · right; simp only [mem_compl_iff, mem_closedBall, dist_zero_right]; linarith
        · left; rw [mem_ball, dist_zero_right]; linarith)
      ⟨0, by simp [hollow], by simp⟩ ⟨y, by simp [hollow, ny]; norm_num, by simp only [mem_compl_iff, mem_closedBall, dist_zero_right, ny]; norm_num⟩
    simp only [mem_ball, mem_compl_iff, mem_closedBall, dist_zero_right] at h1 h2; linarith
  · rintro ⟨u, c, L, r, C⟩
    have r0 := C.room; have hc := C.steep
    let s := min (r / 2) 1
    have s0 : 0 < s := lt_min (by linarith) zero_lt_one
    have s1 : s ≤ 1 := min_le_right _ _
    have sr : s < r := (min_le_left _ _).trans_lt (by linarith)
    have n : ‖s • u‖ = s := by rw [norm_smul, C.unit, mul_one, Real.norm_eq_abs, abs_of_pos s0]
    have := C.rises 0 0 s (by simpa using r0) (mem_ball_self r0) s0.le (by rw [zero_add, mem_ball, dist_zero_right, n]; exact sr)
    rw [zero_add] at this
    have a : hollow 0 (0 : E3) = 0 := by simp [hollow]
    have b : hollow 0 (s • u) ≤ 0 := by unfold hollow; rw [n]; exact max_le (by linarith) (by linarith)
    nlinarith [mul_pos hc s0]
end Geo

#print axioms Geo.lesser_real
#print axioms Geo.greater_real
#print axioms Geo.formula_steady
#print axioms Geo.side_le
#print axioms Geo.value_steady
#print axioms Geo.Slopes.climbs
#print axioms Geo.value_cont
#print axioms Geo.formula_structure
#print axioms Geo.vol_space
#print axioms Geo.formula_rate
#print axioms Geo.dist_slope
#print axioms Geo.sphere_area
#print axioms Geo.outside_joined
#print axioms Geo.hollow_opens
