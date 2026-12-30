import Mathlib.Topology.Connected.TotallyDisconnected
import Mathlib.Topology.Connected.Clopen
import Mathlib.Topology.MetricSpace.Lipschitz
import RealClimb
/-! A shape keeps its structure while its slope does not vanish on its skin. No flow is needed: near each point of the skin
the shape is moved along straight lines, one small region after the other. -/
set_option linter.unusedSectionVars false
namespace Geo
open Metric Set Filter
open scoped NNReal Topology

variable {V : Type*} [NormedAddCommGroup V] [NormedSpace ℝ V]

/-- Two functions that rise along `u` in a ball, and differ only within a compact part of it. -/
structure Rising (f g : V → ℝ) (u x0 : V) (r c : ℝ) (A : Set V) : Prop where
  steep : 0 < c
  cf : Continuous f
  cg : Continuous g
  uf : ∀ x s, x ∈ ball x0 r → 0 ≤ s → x + s • u ∈ ball x0 r → f x + c * s ≤ f (x + s • u)
  ug : ∀ x s, x ∈ ball x0 r → 0 ≤ s → x + s • u ∈ ball x0 r → g x + c * s ≤ g (x + s • u)
  compact : IsCompact A
  inside : A ⊆ ball x0 r
  same : ∀ x, x ∉ A → f x = g x
  moves : u ≠ 0
variable {f g : V → ℝ} {u x0 : V} {r c : ℝ} {A : Set V}
theorem Rising.symm (R : Rising f g u x0 r c A) : Rising g f u x0 r c A :=
  ⟨R.steep, R.cg, R.cf, R.ug, R.uf, R.compact, R.inside, fun x h => (R.same x h).symm, R.moves⟩
/-- Seen from the other side: what rises one way falls the other. -/
theorem Rising.turn (R : Rising f g u x0 r c A) : Rising (fun x => -f x) (fun x => -g x) (-u) x0 r c A := by
  have go : ∀ h : V → ℝ, (∀ x s, x ∈ ball x0 r → 0 ≤ s → x + s • u ∈ ball x0 r → h x + c * s ≤ h (x + s • u)) →
      ∀ x s, x ∈ ball x0 r → 0 ≤ s → x + s • (-u) ∈ ball x0 r → -h x + c * s ≤ -h (x + s • (-u)) := by
    intro h up x s hx hs hy
    have := up (x + s • (-u)) s hy hs (by simpa using hx)
    simp only [smul_neg, neg_add_cancel_right] at this ⊢; linarith
  exact ⟨R.steep, R.cf.neg, R.cg.neg, go f R.uf, go g R.ug, R.compact, R.inside, fun x h => by rw [R.same x h], neg_ne_zero.2 R.moves⟩
/-- From a point where `g` is too low, a way up along `u` leads to where it is not. -/
theorem Rising.up (R : Rising f g u x0 r c A) {x : V} (hx : x ∈ ball x0 r) (h : g x ≤ f x) :
    ∃ s : ℝ, x + s • u ∈ ball x0 r ∧ g (x + s • u) = f x := by
  by_cases hA : x ∈ A
  swap
  · exact ⟨0, by simpa using hx, by simp [R.same x hA]⟩
  -- somewhere further on the line the two agree again
  have off : ∃ s : ℝ, 0 ≤ s ∧ x + s • u ∈ ball x0 r ∧ x + s • u ∉ A := by
    by_contra no; push Not at no
    have em : Topology.IsClosedEmbedding fun s : ℝ => x + s • u :=
      (Homeomorph.addLeft x).isClosedEmbedding.comp (isClosedEmbedding_smul_left R.moves)
    have cJ : IsCompact ({s : ℝ | x + s • u ∈ A} ∩ Ici 0) := (em.isCompact_preimage R.compact).inter_right isClosed_Ici
    obtain ⟨m, ⟨mA, m0⟩, top⟩ := cJ.exists_isGreatest ⟨0, by simpa using hA, mem_Ici.2 le_rfl⟩
    have o : IsOpen {s : ℝ | x + s • u ∈ ball x0 r} := isOpen_ball.preimage em.continuous
    obtain ⟨ε, hε, near⟩ := Metric.isOpen_iff.1 o m (R.inside mA)
    have hb : m + ε / 2 ∈ ball m ε := by rw [mem_ball, Real.dist_eq, add_sub_cancel_left, abs_of_pos (half_pos hε)]; linarith
    have m0 : 0 ≤ m := m0
    have := top ⟨no _ (by linarith) (near hb), (by show 0 ≤ m + ε / 2; linarith)⟩
    linarith
  obtain ⟨s, hs, hb, hn⟩ := off
  have hi := R.uf x s hx hs hb
  rw [R.same _ hn] at hi
  have co : ContinuousOn (fun s : ℝ => g (x + s • u)) (Icc 0 s) := (R.cg.comp (by fun_prop)).continuousOn
  obtain ⟨m, hm, e⟩ := intermediate_value_Icc hs co (show f x ∈ _ from ⟨by simpa using h, by nlinarith [R.steep]⟩)
  refine ⟨m, ?_, e⟩
  have cv := (convex_ball x0 r).add_smul_mem hx hb (t := if s = 0 then 0 else m / s)
  by_cases z : s = 0
  · have : m = 0 := le_antisymm (z ▸ hm.2) hm.1
    simpa [this] using hx
  · have p : 0 < s := lt_of_le_of_ne hs (Ne.symm z)
    have := cv (by rw [ite_eq_right z]; exact ⟨div_nonneg hm.1 hs, (div_le_one p).2 hm.2⟩)
    rwa [ite_eq_right z, smul_smul, div_mul_cancel₀ _ z] at this
theorem Rising.root (R : Rising f g u x0 r c A) {x : V} (hx : x ∈ ball x0 r) : ∃ s : ℝ, x + s • u ∈ ball x0 r ∧ g (x + s • u) = f x := by
  rcases le_total (g x) (f x) with h | h
  · exact R.up hx h
  · obtain ⟨s, h1, h2⟩ := R.turn.up hx (neg_le_neg h)
    exact ⟨-s, by simpa using h1, by simpa using h2⟩
theorem Rising.one (R : Rising f g u x0 r c A) {x : V} {s s' : ℝ} (h : x + s • u ∈ ball x0 r) (h' : x + s' • u ∈ ball x0 r)
    (e : g (x + s • u) = g (x + s' • u)) : s = s' := by
  have go : ∀ s s' : ℝ, x + s • u ∈ ball x0 r → x + s' • u ∈ ball x0 r → g (x + s • u) = g (x + s' • u) → s ≤ s' → s = s' := by
    intro s s' h h' e l
    have q : x + s • u + (s' - s) • u = x + s' • u := by rw [add_assoc, ← add_smul]; congr 2; ring
    have := R.ug (x + s • u) (s' - s) h (by linarith) (by rw [q]; exact h')
    rw [q, ← e] at this; nlinarith [R.steep]
  rcases le_total s s' with l | l
  · exact go s s' h h' e l
  · exact (go s' s h' h e.symm l).symm

open Classical in
/-- How far a point is moved along `u`. -/
noncomputable def Rising.far (R : Rising f g u x0 r c A) (x : V) : ℝ := if h : x ∈ ball x0 r then (R.root h).choose else 0
noncomputable def Rising.move (R : Rising f g u x0 r c A) (x : V) : V := x + R.far x • u
theorem Rising.far_in (R : Rising f g u x0 r c A) {x : V} (h : x ∈ ball x0 r) : R.move x ∈ ball x0 r ∧ g (R.move x) = f x := by
  unfold move far; rw [dite_eq_left h]; exact (R.root h).choose_spec
theorem Rising.far_eq (R : Rising f g u x0 r c A) {x : V} (h : x ∈ ball x0 r) {s : ℝ} (h1 : x + s • u ∈ ball x0 r) (h2 : g (x + s • u) = f x) : R.far x = s :=
  R.one (R.far_in h).1 h1 ((R.far_in h).2.trans h2.symm)
/-- What is off the part where the two differ stays where it is. -/
theorem Rising.rest (R : Rising f g u x0 r c A) {x : V} (h : x ∉ A) : R.move x = x := by
  unfold move
  by_cases b : x ∈ ball x0 r
  · rw [R.far_eq b (s := 0) (by simpa using b) (by simp [R.same x h])]; simp
  · unfold far; rw [dite_eq_right b]; simp
/-- The one function after the move is the other. -/
theorem Rising.value (R : Rising f g u x0 r c A) (x : V) : g (R.move x) = f x := by
  by_cases b : x ∈ ball x0 r
  · exact (R.far_in b).2
  · have n : x ∉ A := fun h => b (R.inside h)
    rw [R.rest n, R.same x n]
theorem Rising.back (R : Rising f g u x0 r c A) (x : V) : R.symm.move (R.move x) = x := by
  by_cases b : x ∈ ball x0 r
  · have h := R.far_in b
    have e : R.move x + (-R.far x) • u = x := by unfold move; rw [neg_smul, add_neg_cancel_right]
    have := R.symm.far_eq h.1 (s := -R.far x) (by rw [e]; exact b) (by rw [e]; exact h.2.symm)
    show R.move x + R.symm.far (R.move x) • u = x
    rw [this, e]
  · have n : x ∉ A := fun h => b (R.inside h)
    rw [R.rest n, R.symm.rest n]
theorem Rising.cont (R : Rising f g u x0 r c A) : Continuous R.move := by
  rw [continuous_iff_continuousAt]; intro x
  by_cases hA : x ∈ A
  swap
  · have : ∀ᶠ y in 𝓝 x, R.move y = y := (R.compact.isClosed.isOpen_compl.mem_nhds hA |> fun h => mem_of_superset h fun y hy => R.rest hy)
    exact (continuousAt_id.congr (this.mono fun y hy => hy.symm))
  have b := R.inside hA
  have far : ContinuousAt R.far x := by
    rw [Metric.continuousAt_iff']; intro ε hε
    obtain ⟨h1, h2⟩ := R.far_in b
    set s := R.far x with hs
    have o : IsOpen {t : ℝ | x + t • u ∈ ball x0 r} := isOpen_ball.preimage (by fun_prop)
    obtain ⟨m, hm, near⟩ := Metric.isOpen_iff.1 o s h1
    let e := min (m / 2) (ε / 2)
    have e0 : 0 < e := lt_min (by linarith) (by linarith)
    have em : e < m := (min_le_left _ _).trans_lt (by linarith)
    have ee : e < ε := (min_le_right _ _).trans_lt (by linarith)
    have hi : x + (s + e) • u ∈ ball x0 r := near (by rw [mem_ball, Real.dist_eq, add_sub_cancel_left, abs_of_pos e0]; exact em)
    have lo : x + (s - e) • u ∈ ball x0 r := near (by rw [mem_ball, Real.dist_eq, sub_sub_cancel_left, abs_neg, abs_of_pos e0]; exact em)
    have g1 : f x < g (x + (s + e) • u) := by
      have q : x + s • u + e • u = x + (s + e) • u := by rw [add_assoc, ← add_smul]
      have := R.ug (x + s • u) e h1 e0.le (by rw [q]; exact hi)
      rw [q] at this; have h2 : g (x + s • u) = f x := h2; nlinarith [mul_pos R.steep e0]
    have g2 : g (x + (s - e) • u) < f x := by
      have q : x + (s - e) • u + e • u = x + s • u := by rw [add_assoc, ← add_smul]; congr 2; ring
      have := R.ug (x + (s - e) • u) e lo e0.le (by rw [q]; exact h1)
      rw [q] at this; have h2 : g (x + s • u) = f x := h2; nlinarith [mul_pos R.steep e0]
    have l : ∀ t : ℝ, Continuous fun y : V => y + t • u := fun t => by fun_prop
    filter_upwards [isOpen_ball.mem_nhds b, (l _).continuousAt.eventually (isOpen_ball.mem_nhds hi), (l _).continuousAt.eventually (isOpen_ball.mem_nhds lo),
      (R.cf.continuousAt (x := x)).eventually_lt (R.cg.comp (l (s + e))).continuousAt g1, ((R.cg.comp (l (s - e))).continuousAt (x := x)).eventually_lt R.cf.continuousAt g2] with y a1 a2 a3 a4 a5
    have co : ContinuousOn (fun t : ℝ => g (y + t • u)) (Icc (s - e) (s + e)) := (R.cg.comp (by fun_prop)).continuousOn
    obtain ⟨t, ht, q⟩ := intermediate_value_Icc (by linarith) co (show f y ∈ _ from ⟨a5.le, a4.le⟩)
    have tb : y + t • u ∈ ball x0 r := by
      have cv := (convex_ball x0 r).add_smul_mem a3 (y := (2 * e) • u) (by rw [show y + (s - e) • u + (2 * e) • u = y + (s + e) • u by rw [add_assoc, ← add_smul]; congr 2; ring]; exact a2) (t := (t - (s - e)) / (2 * e))
        ⟨div_nonneg (by linarith [ht.1]) (by linarith), (div_le_one (by linarith)).2 (by linarith [ht.2])⟩
      rw [smul_smul, div_mul_cancel₀ _ (by linarith), add_assoc, ← add_smul] at cv
      rwa [show s - e + (t - (s - e)) = t by ring] at cv
    rw [R.far_eq a1 tb q, Real.dist_eq]
    exact (abs_le.2 ⟨by linarith [ht.1], by linarith [ht.2]⟩).trans_lt ee
  exact continuousAt_id.add (far.smul continuousAt_const)
/-- **One step**: space is moved within the ball, without a tear or a fold, so that the one function becomes the other. -/
noncomputable def Rising.homeo (R : Rising f g u x0 r c A) : V ≃ₜ V where
  toFun := R.move
  invFun := R.symm.move
  left_inv := R.back
  right_inv := R.symm.back
  continuous_toFun := R.cont
  continuous_invFun := R.symm.cont

/-! ## All of the skin -/
/-- **The same structure**: space can be moved, without a tear or a fold and only within some ball, so that the one shape becomes the other,
inside to inside, skin to skin and outside to outside. -/
def Alike (f g : V → ℝ) : Prop := ∃ h : V ≃ₜ V, (∀ x, (f x ≤ 0 ↔ g (h x) ≤ 0) ∧ (f x = 0 ↔ g (h x) = 0)) ∧ ∃ R : ℝ, ∀ x, R < ‖x‖ → h x = x
theorem Alike.refl (f : V → ℝ) : Alike f f := ⟨Homeomorph.refl V, fun _ => ⟨Iff.rfl, Iff.rfl⟩, 0, fun _ _ => rfl⟩
theorem Alike.symm {f g : V → ℝ} (a : Alike f g) : Alike g f := by
  obtain ⟨h, e, R, hR⟩ := a
  refine ⟨h.symm, fun x => ?_, R, fun x hx => (h.symm_apply_eq).2 (hR x hx).symm⟩
  have := e (h.symm x); rw [h.apply_symm_apply] at this; exact ⟨this.1.symm, this.2.symm⟩
theorem Alike.trans {f g k : V → ℝ} (a : Alike f g) (b : Alike g k) : Alike f k := by
  obtain ⟨h, e, R, hR⟩ := a; obtain ⟨h', e', R', hR'⟩ := b
  refine ⟨h.trans h', fun x => ⟨(e x).1.trans (e' _).1, (e x).2.trans (e' _).2⟩, max R R', fun x hx => ?_⟩
  show h' (h x) = x
  rw [hR x ((le_max_left _ _).trans_lt hx), hR' x ((le_max_right _ _).trans_lt hx)]

variable {Q : Type*} [PseudoMetricSpace Q] {F : Q → V → ℝ} {t0 : Q}
/-- `F t0`, with as much of `F t` mixed in as `χ` says at each point. -/
def mixed (F : Q → V → ℝ) (t0 t : Q) (χ : V → ℝ) (x : V) : ℝ := F t0 x + χ x * (F t x - F t0 x)
/-- Mixed gently enough, it rises where both do. -/
theorem mixed_rises {L Λ : ℝ} (C : Climb F t0 x0 u c L r) {χ : V → ℝ} (h01 : ∀ x, 0 ≤ χ x ∧ χ x ≤ 1) (hΛ : ∀ x y, |χ x - χ y| ≤ Λ * ‖x - y‖)
    {t : Q} (ht : dist t t0 < r) (small : Λ * (L * dist t t0) ≤ c / 2) (x : V) (s : ℝ) (hx : x ∈ ball x0 r) (hs : 0 ≤ s) (hy : x + s • u ∈ ball x0 r) :
    mixed F t0 t χ x + c / 2 * s ≤ mixed F t0 t χ (x + s • u) := by
  have r0 := C.room
  have a := C.rises t0 x s (by simpa using r0) hx hs hy
  have b := C.rises t x s ht hx hs hy
  have d := C.steady t t0 x x ht (by simpa using r0) hx hx
  rw [sub_self, norm_zero, add_zero] at d
  have e := hΛ (x + s • u) x
  rw [add_sub_cancel_left, norm_smul, C.unit, mul_one, Real.norm_eq_abs, abs_of_nonneg hs] at e
  have k := h01 (x + s • u)
  have Ls : 0 ≤ Λ * s := (abs_nonneg _).trans e
  have p : |(χ (x + s • u) - χ x) * (F t x - F t0 x)| ≤ c / 2 * s := by
    rw [abs_mul]
    calc _ ≤ (Λ * s) * (L * dist t t0) := mul_le_mul e d (abs_nonneg _) Ls
      _ = Λ * (L * dist t t0) * s := by ring
      _ ≤ _ := by gcongr
  have p := (abs_le.1 p).1
  have q1 := mul_nonneg (sub_nonneg.2 k.2) (sub_nonneg.2 a)
  have q2 := mul_nonneg k.1 (sub_nonneg.2 b)
  unfold mixed; nlinarith

/-- One near `x0` and nothing farther off. -/
noncomputable def bump (x0 : V) (r : ℝ) (x : V) : ℝ := max 0 (min 1 (3 - 6 / r * dist x x0))
theorem bump_01 (x0 : V) (r : ℝ) (x : V) : 0 ≤ bump x0 r x ∧ bump x0 r x ≤ 1 := ⟨le_max_left _ _, max_le zero_le_one (min_le_left _ _)⟩
theorem bump_one {x0 x : V} {r : ℝ} (hr : 0 < r) (h : x ∈ closedBall x0 (r / 3)) : bump x0 r x = 1 := by
  have : 6 / r * dist x x0 ≤ 6 / r * (r / 3) := by gcongr; exact h
  have e : 6 / r * (r / 3) = 2 := by field_simp; norm_num
  rw [bump, min_eq_left (by linarith), max_eq_right zero_le_one]
theorem bump_zero {x0 x : V} {r : ℝ} (hr : 0 < r) (h : x ∉ closedBall x0 (r / 2)) : bump x0 r x = 0 := by
  have : 6 / r * (r / 2) ≤ 6 / r * dist x x0 := by gcongr; exact (not_le.1 h).le
  have e : 6 / r * (r / 2) = 3 := by field_simp; norm_num
  exact max_eq_left ((min_le_right _ _).trans (by linarith))
theorem bump_gentle (x0 : V) {r : ℝ} (hr : 0 < r) (x y : V) : |bump x0 r x - bump x0 r y| ≤ 6 / r * ‖x - y‖ := by
  have a := abs_max_sub_max_le_abs (min 1 (3 - 6 / r * dist x x0)) (min 1 (3 - 6 / r * dist y x0)) 0
  have b := abs_min_sub_min_le_max 1 (3 - 6 / r * dist x x0) 1 (3 - 6 / r * dist y x0)
  rw [sub_self, abs_zero, max_eq_right (abs_nonneg _)] at b
  have d : |3 - 6 / r * dist x x0 - (3 - 6 / r * dist y x0)| ≤ 6 / r * ‖x - y‖ := by
    rw [show 3 - 6 / r * dist x x0 - (3 - 6 / r * dist y x0) = 6 / r * (dist y x0 - dist x x0) by ring, abs_mul, abs_of_pos (by positivity : 0 < 6 / r), ← dist_eq_norm, dist_comm x y]
    gcongr; exact abs_dist_sub_le _ _ _
  unfold bump; rw [max_comm 0, max_comm 0]; exact a.trans (b.trans d)
theorem gentle_cont {χ : V → ℝ} {Λ : ℝ} (h : ∀ x y, |χ x - χ y| ≤ Λ * ‖x - y‖) : Continuous χ := by
  refine (LipschitzWith.of_dist_le_mul (K := Λ.toNNReal) fun x y => ?_).continuous
  rw [Real.dist_eq, dist_eq_norm]; exact (h x y).trans (by gcongr; exact Real.le_coe_toNNReal _)

variable [FiniteDimensional ℝ V]
/-- **One region after the other**, as far as finitely many balls reach. -/
theorem mix_all (cont : Continuous fun p : Q × V => F p.1 p.2) (T : Finset V) (u : V → V) (c L r : V → ℝ) (C : ∀ x ∈ T, Climb F t0 x (u x) (c x) (L x) (r x)) :
    ∃ (χ : V → ℝ) (Λ : ℝ), 0 ≤ Λ ∧ (∀ x, 0 ≤ χ x ∧ χ x ≤ 1) ∧ (∀ x y, |χ x - χ y| ≤ Λ * ‖x - y‖) ∧ (∀ i ∈ T, ∀ x ∈ closedBall i (r i / 3), χ x = 1) ∧
      ∀ᶠ t in 𝓝 t0, ∃ h : V ≃ₜ V, (∀ x, mixed F t0 t χ (h x) = F t0 x) ∧ ∃ R : ℝ, ∀ x, R < ‖x‖ → h x = x := by
  classical
  have := FiniteDimensional.proper_real V
  have ct : ∀ t, Continuous (F t) := fun t => cont.comp (continuous_const.prodMk continuous_id)
  induction T using Finset.induction_on with
  | empty => exact ⟨fun _ => 0, 0, le_rfl, by simp, by simp, by simp, Eventually.of_forall fun t => ⟨Homeomorph.refl V, by simp [mixed], 0, fun _ _ => rfl⟩⟩
  | insert i T _ ih =>
    obtain ⟨χ, Λ, Λ0, h01, gen, one, ev⟩ := ih fun x hx => C x (Finset.mem_insert_of_mem hx)
    have C := C i (Finset.mem_insert_self _ _)
    have r0 := C.room
    let β := bump i (r i)
    let χ' : V → ℝ := fun x => 1 - (1 - χ x) * (1 - β x)
    have q : 0 < 6 / r i := by positivity
    have b01 : ∀ x, 0 ≤ β x ∧ β x ≤ 1 := bump_01 i (r i)
    have h01' : ∀ x, 0 ≤ χ' x ∧ χ' x ≤ 1 := by
      intro x; have a := h01 x; have b := b01 x
      have p1 := mul_nonneg (sub_nonneg.2 a.2) (sub_nonneg.2 b.2)
      have p2 := (mul_le_of_le_one_left (sub_nonneg.2 b.2) (by linarith : 1 - χ x ≤ 1)).trans (by linarith : 1 - β x ≤ 1)
      exact ⟨by simp only [χ']; linarith, by simp only [χ']; linarith⟩
    have gen' : ∀ x y, |χ' x - χ' y| ≤ (Λ + 6 / r i) * ‖x - y‖ := by
      intro x y
      have e : χ' x - χ' y = (χ x - χ y) * (1 - β x) + (1 - χ y) * (β x - β y) := by simp only [χ']; ring
      have a := h01 y; have b := b01 x
      calc |χ' x - χ' y| ≤ |χ x - χ y| * |1 - β x| + |1 - χ y| * |β x - β y| := by rw [e, ← abs_mul, ← abs_mul]; exact abs_add_le _ _
        _ ≤ (Λ * ‖x - y‖) * 1 + 1 * (6 / r i * ‖x - y‖) := by
          gcongr
          · exact gen x y
          · rw [abs_of_nonneg (by linarith)]; linarith
          · rw [abs_of_nonneg (by linarith)]; linarith
          · exact bump_gentle i r0 x y
        _ = _ := by ring
    refine ⟨χ', Λ + 6 / r i, by positivity, h01', gen', ?_, ?_⟩
    · intro j hj x hx
      rcases Finset.mem_insert.1 hj with rfl | hj
      · simp only [χ', β, bump_one r0 hx]; ring
      · simp only [χ', one j hj x hx]; ring
    have close : ∀ᶠ t in 𝓝 t0, dist t t0 < r i ∧ (Λ + 6 / r i) * (L i * dist t t0) < c i / 2 := by
      have d : Continuous fun t : Q => dist t t0 := by fun_prop
      refine (d.continuousAt.eventually (gt_mem_nhds (by simpa using r0))).and ?_
      have : Continuous fun t : Q => (Λ + 6 / r i) * (L i * dist t t0) := by fun_prop
      exact this.continuousAt.eventually (gt_mem_nhds (by simpa using C.steep))
    filter_upwards [ev, close] with t ⟨h, val, R, hR⟩ ⟨near, small⟩
    have small1 : Λ * (L i * dist t t0) ≤ c i / 2 := by
      refine le_trans ?_ small.le
      have := C.wide; gcongr; linarith
    have step : Rising (mixed F t0 t χ) (mixed F t0 t χ') (u i) i (r i) (c i / 2) (closedBall i (r i / 2)) := {
      steep := by linarith [C.steep]
      cf := (ct t0).add ((gentle_cont gen).mul ((ct t).sub (ct t0)))
      cg := (ct t0).add ((gentle_cont gen').mul ((ct t).sub (ct t0)))
      uf := mixed_rises C h01 gen near small1
      ug := mixed_rises C h01' gen' near small.le
      compact := isCompact_closedBall _ _
      inside := closedBall_subset_ball (by linarith)
      same := fun x hx => by simp only [mixed, χ', β, bump_zero r0 hx]; ring
      moves := by rintro z; have := C.unit; rw [z, norm_zero] at this; exact zero_ne_one this }
    refine ⟨h.trans step.homeo, fun x => (step.value (h x)).trans (val x), max R (‖i‖ + r i / 2), fun x hx => ?_⟩
    show step.move (h x) = x
    rw [hR x ((le_max_left _ _).trans_lt hx)]
    refine step.rest fun hm => ?_
    have := (le_max_right R (‖i‖ + r i / 2)).trans_lt hx
    rw [mem_closedBall, dist_eq_norm] at hm
    have := norm_le_insert' x i; linarith

/-- **For settings close by, the structure is the same.** -/
theorem alike_near (cont : Continuous fun p : Q × V => F p.1 p.2) {R : ℝ} (bounded : ∀ᶠ t in 𝓝 t0, ∀ x, F t x ≤ 0 → ‖x‖ ≤ R)
    (climbs : ∀ x, F t0 x = 0 → Climbs F t0 x) : ∀ᶠ t in 𝓝 t0, Alike (F t0) (F t) := by
  have := FiniteDimensional.proper_real V
  have ct : ∀ t, Continuous (F t) := fun t => cont.comp (continuous_const.prodMk continuous_id)
  have cskin : IsCompact {x | F t0 x = 0} := by
    refine (isCompact_closedBall (0:V) R).of_isClosed_subset (isClosed_eq (ct t0) continuous_const) fun x hx => ?_
    rw [mem_closedBall, dist_zero_right]; exact bounded.self_of_nhds x (le_of_eq hx)
  choose! u c L r C using climbs
  obtain ⟨T, hT, cover⟩ := cskin.elim_nhds_subcover (fun x => ball x (r x / 3)) fun x hx => ball_mem_nhds x (by have := (C x hx).room; linarith)
  obtain ⟨χ, Λ, _, h01, _, one, ev⟩ := mix_all cont T u c L r fun x hx => C x (hT x hx)
  let K := closedBall (0:V) R \ ⋃ x ∈ T, ball x (r x / 3)
  have hK : IsCompact K := (isCompact_closedBall _ _).diff (isOpen_biUnion fun x _ => isOpen_ball)
  -- away from the skin both are on one side for a while
  have side : ∀ᶠ t in 𝓝 t0, ∀ x ∈ K, (F t0 x < 0 ∧ F t x < 0) ∨ (0 < F t0 x ∧ 0 < F t x) := by
    refine hK.eventually_forall_of_forall_eventually fun x hx => ?_
    have nz : F t0 x ≠ 0 := fun z => hx.2 (cover z)
    have c1 : ContinuousAt (fun p : Q × V => F p.1 p.2) (t0, x) := cont.continuousAt
    have c2 : ContinuousAt (fun p : Q × V => F t0 p.2) (t0, x) := (cont.comp (continuous_const.prodMk continuous_snd)).continuousAt
    rcases lt_or_gt_of_ne nz with h | h
    · filter_upwards [c1.eventually (gt_mem_nhds h), c2.eventually (gt_mem_nhds h)] with p a b using .inl ⟨b, a⟩
    · filter_upwards [c1.eventually (lt_mem_nhds h), c2.eventually (lt_mem_nhds h)] with p a b using .inr ⟨b, a⟩
  filter_upwards [ev, side, bounded] with t ⟨h, val, off⟩ hs hb
  refine ⟨h, fun x => ?_, off⟩
  rw [← val x]
  generalize h x = y
  have key : F t y = mixed F t0 t χ y ∨ (mixed F t0 t χ y < 0 ∧ F t y < 0) ∨ (0 < mixed F t0 t χ y ∧ 0 < F t y) := by
    by_cases inT : ∃ i ∈ T, y ∈ ball i (r i / 3)
    · obtain ⟨i, hi, m⟩ := inT
      left; rw [mixed, one i hi y (ball_subset_closedBall m)]; ring
    have two : (F t0 y < 0 ∧ F t y < 0) ∨ (0 < F t0 y ∧ 0 < F t y) := by
      by_cases inb : y ∈ closedBall (0:V) R
      · exact hs y ⟨inb, by simpa using inT⟩
      · rw [mem_closedBall, dist_zero_right] at inb
        exact .inr ⟨not_le.1 fun k => inb (bounded.self_of_nhds y k), not_le.1 fun k => inb (hb y k)⟩
    have a := h01 y
    have e : mixed F t0 t χ y = (1 - χ y) * F t0 y + χ y * F t y := by rw [mixed]; ring
    right; rw [e]
    rcases two with ⟨p, q⟩ | ⟨p, q⟩
    · refine .inl ⟨?_, q⟩
      rcases eq_or_lt_of_le a.1 with z | z
      · rw [← z]; linarith
      · nlinarith [mul_pos z (neg_pos.2 q), mul_nonneg (sub_nonneg.2 a.2) (neg_pos.2 p).le]
    · refine .inr ⟨?_, q⟩
      rcases eq_or_lt_of_le a.1 with z | z
      · rw [← z]; linarith
      · nlinarith [mul_pos z q, mul_nonneg (sub_nonneg.2 a.2) p.le]
  rcases key with k | ⟨k, l⟩ | ⟨k, l⟩
  · rw [k]; exact ⟨Iff.rfl, Iff.rfl⟩
  · exact ⟨⟨fun _ => l.le, fun _ => k.le⟩, ⟨fun z => absurd z k.ne, fun z => absurd z l.ne⟩⟩
  · exact ⟨⟨fun z => absurd z (not_le.2 k), fun z => absurd z (not_le.2 l)⟩, ⟨fun z => absurd z k.ne', fun z => absurd z l.ne'⟩⟩

/-- **A shape keeps its structure while its slope does not vanish on its skin.** `Q` is any range of settings in one piece: that of one slider,
or a box of many. Between any two of them no wall, hole, hollow or loose piece comes or goes. -/
theorem structure_stays [PreconnectedSpace Q] (cont : Continuous fun p : Q × V => F p.1 p.2)
    (bounded : ∀ t0, ∃ R : ℝ, ∀ᶠ t in 𝓝 t0, ∀ x, F t x ≤ 0 → ‖x‖ ≤ R) (climbs : ∀ t x, F t x = 0 → Climbs F t x) (a b : Q) : Alike (F a) (F b) := by
  have o : ∀ a, IsOpen {b | Alike (F a) (F b)} := fun a => isOpen_iff_mem_nhds.2 fun b hb => by
    obtain ⟨R, hR⟩ := bounded b
    exact (alike_near cont hR (climbs b)).mono fun t ht => hb.trans ht
  have cl : IsClopen {b | Alike (F a) (F b)} := by
    refine ⟨isOpen_compl_iff.1 (isOpen_iff_mem_nhds.2 fun b hb => ?_), o a⟩
    obtain ⟨R, hR⟩ := bounded b
    exact (alike_near cont hR (climbs b)).mono fun t ht h => hb (h.trans ht.symm)
  have : b ∈ {b | Alike (F a) (F b)} := by rw [cl.eq_univ ⟨a, Alike.refl _⟩]; exact mem_univ b
  exact this
/-- The two shapes are the same up to stretching and bending, and so is what is outside them. -/
theorem Alike.solids {f g : V → ℝ} (a : Alike f g) : Nonempty ({x // f x ≤ 0} ≃ₜ {x // g x ≤ 0}) ∧ Nonempty ({x // ¬ f x ≤ 0} ≃ₜ {x // ¬ g x ≤ 0}) := by
  obtain ⟨h, e, _⟩ := a
  exact ⟨⟨h.subtype fun x => (e x).1⟩, ⟨h.subtype fun x => not_congr (e x).1⟩⟩
/-- **As many loose pieces**, and as many pieces of air: the outside, and each closed hollow. -/
theorem Alike.pieces {f g : V → ℝ} (a : Alike f g) : Nat.card (ConnectedComponents {x // f x ≤ 0}) = Nat.card (ConnectedComponents {x // g x ≤ 0}) ∧
    Nat.card (ConnectedComponents {x // ¬ f x ≤ 0}) = Nat.card (ConnectedComponents {x // ¬ g x ≤ 0}) := by
  have go : ∀ {X Y : Type _} [TopologicalSpace X] [TopologicalSpace Y], X ≃ₜ Y → Nat.card (ConnectedComponents X) = Nat.card (ConnectedComponents Y) := by
    intro X Y _ _ h
    refine Nat.card_congr ⟨h.continuous.connectedComponentsMap, h.symm.continuous.connectedComponentsMap, fun x => ?_, fun x => ?_⟩
    · obtain ⟨x, rfl⟩ := ConnectedComponents.surjective_coe x; simp [Continuous.connectedComponentsMap]
    · obtain ⟨x, rfl⟩ := ConnectedComponents.surjective_coe x; simp [Continuous.connectedComponentsMap]
  obtain ⟨⟨h⟩, ⟨k⟩⟩ := a.solids
  exact ⟨go h, go k⟩
end Geo

#print axioms Geo.Rising.symm
#print axioms Geo.Rising.turn
#print axioms Geo.Rising.up
#print axioms Geo.Rising.root
#print axioms Geo.Rising.one
#print axioms Geo.Rising.far_in
#print axioms Geo.Rising.far_eq
#print axioms Geo.Rising.rest
#print axioms Geo.Rising.value
#print axioms Geo.Rising.back
#print axioms Geo.Rising.cont
#print axioms Geo.Alike.refl
#print axioms Geo.Alike.symm
#print axioms Geo.Alike.trans
#print axioms Geo.mixed_rises
#print axioms Geo.bump_01
#print axioms Geo.bump_one
#print axioms Geo.bump_zero
#print axioms Geo.bump_gentle
#print axioms Geo.gentle_cont
#print axioms Geo.mix_all
#print axioms Geo.alike_near
#print axioms Geo.structure_stays
#print axioms Geo.Alike.solids
#print axioms Geo.Alike.pieces
