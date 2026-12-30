import Mathlib.MeasureTheory.Measure.Lebesgue.EqHaar
import Mathlib.MeasureTheory.Measure.Lebesgue.VolumeOfBalls
import Mathlib.MeasureTheory.Group.Measure
import RealMesh
import RealSpace
import Air
/-! Inside and outside of a closed mesh: every point is one or the other, the triangles part them, far away is air, and the volume the checker
adds up is that of the inside. -/
namespace Geo
open MeasureTheory Set Filter

/-! ## Almost every ray is fair -/
/-- A plane fills no space. -/
theorem plane_null (u : V ℝ) (n : ¬ (u.x = 0 ∧ u.y = 0 ∧ u.z = 0)) (k : ℝ) :
    ∀ᵐ p : Fin 3 → ℝ, u.x * p 0 + u.y * p 1 + u.z * p 2 ≠ k := by
  let f : (Fin 3 → ℝ) →ₗ[ℝ] ℝ := u.x • LinearMap.proj 0 + u.y • LinearMap.proj 1 + u.z • LinearMap.proj 2
  have fv : ∀ p, f p = u.x * p 0 + u.y * p 1 + u.z * p 2 := fun p => by simp [f]
  have s0 : 0 < u.x * u.x + u.y * u.y + u.z * u.z := by
    by_contra h
    have a := mul_self_nonneg u.x; have b := mul_self_nonneg u.y; have c := mul_self_nonneg u.z
    exact n ⟨mul_self_eq_zero.1 (by linarith), mul_self_eq_zero.1 (by linarith), mul_self_eq_zero.1 (by linarith)⟩
  have f0 : f ![u.x, u.y, u.z] = u.x * u.x + u.y * u.y + u.z * u.z := by rw [fv]; simp
  let q : Fin 3 → ℝ := (k / (u.x * u.x + u.y * u.y + u.z * u.z)) • ![u.x, u.y, u.z]
  have fq : f q = k := by rw [map_smul, f0, smul_eq_mul, div_mul_cancel₀ _ s0.ne']
  have top : LinearMap.ker f ≠ ⊤ := by
    intro h
    have : ![u.x, u.y, u.z] ∈ LinearMap.ker f := h ▸ Submodule.mem_top
    rw [LinearMap.mem_ker, f0] at this; linarith
  have z := Measure.addHaar_submodule (MeasureTheory.volume : MeasureTheory.Measure (Fin 3 → ℝ)) (LinearMap.ker f) top
  rw [ae_iff]
  have e : {p : Fin 3 → ℝ | ¬ (u.x * p 0 + u.y * p 1 + u.z * p 2 ≠ k)} = (fun p => p - q) ⁻¹' (LinearMap.ker f : Set (Fin 3 → ℝ)) := by
    ext p; rw [mem_preimage, SetLike.mem_coe, LinearMap.mem_ker, map_sub, fq, fv, sub_eq_zero]; simp
  have t := (measurePreserving_sub_right (MeasureTheory.volume : MeasureTheory.Measure (Fin 3 → ℝ)) q).measure_preimage (LinearMap.ker f).closed_of_finiteDimensional.measurableSet.nullMeasurableSet
  rw [e, t, z]
/-- `o` is in line with `a` and `b`. -/
def InLine (o a b : P) : Prop := (a.y - o.y) * (b.z - o.z) - (a.z - o.z) * (b.y - o.y) = 0 ∧ (a.z - o.z) * (b.x - o.x) - (a.x - o.x) * (b.z - o.z) = 0 ∧
  (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x) = 0
/-- What grows with `n` is not zero for long. -/
theorem soon_not (A B C : Int) (h : ¬ (B = 0 ∧ C = 0)) : ∀ᶠ n : ℕ in atTop, A + n * B + n * n * C ≠ 0 := by
  filter_upwards [eventually_gt_atTop (A.natAbs + B.natAbs)] with n hn e
  have hn : |A| + |B| < (n : ℤ) := by rw [Int.abs_eq_natAbs, Int.abs_eq_natAbs]; exact_mod_cast hn
  have a := abs_nonneg A; have b := abs_nonneg B
  have n1 : (1 : ℤ) ≤ n := by linarith
  by_cases c : C = 0
  · have : 1 ≤ |B| := Int.one_le_abs fun b0 => h ⟨b0, c⟩
    have e2 : A = -(n * B) := by rw [c] at e; linarith
    have : |A| = n * |B| := by rw [e2, abs_neg, abs_mul, abs_of_pos (by linarith : (0:ℤ) < n)]
    nlinarith
  · have : 1 ≤ |C| := Int.one_le_abs c
    have e2 : n * n * C = -(A + n * B) := by linarith
    have l : (n : ℤ) * n * |C| ≤ |A| + n * |B| := by
      calc (n : ℤ) * n * |C| = |(n : ℤ) * n * C| := by rw [abs_mul, abs_of_pos (mul_pos (by linarith : (0:ℤ) < n) (by linarith : (0:ℤ) < n))]
        _ = |A + n * B| := by rw [e2, abs_neg]
        _ ≤ |A| + |n * B| := abs_add_le _ _
        _ = _ := by rw [abs_mul, abs_of_pos (by linarith : (0:ℤ) < n)]
    nlinarith [mul_nonneg (by linarith : (0:ℤ) ≤ n) a, mul_nonneg (mul_nonneg (by linarith : (0:ℤ) ≤ n) (by linarith : (0:ℤ) ≤ n)) (by linarith : 0 ≤ |C| - 1)]
theorem off_line (a b : P) (h : a ≠ b) : ∀ᶠ n : ℕ in atTop, ¬ InLine ⟨n, n * n, n * n * n⟩ a b := by
  by_cases c : a.y - b.y = 0 ∧ b.x - a.x = 0
  · have cz : b.z - a.z ≠ 0 := by
      intro z; apply h; cases a; cases b; simp only [P.mk.injEq] at *; omega
    filter_upwards [soon_not (a.y * (b.z - a.z)) 0 (a.z - b.z) (by omega)] with n hn l
    apply hn
    have := l.1
    have e : b.y = a.y := by omega
    simp only [e] at this; linear_combination this
  · filter_upwards [soon_not (a.x * b.y - a.y * b.x) (a.y - b.y) (b.x - a.x) c] with n hn l
    apply hn; have := l.2.2; simp only at this; linear_combination this
/-- No triangle names one place twice. -/
def Mesh.apart (m : Mesh) : Prop := ∀ f ∈ m.faces, m.corner f.1 ≠ m.corner f.2.1 ∧ m.corner f.2.1 ≠ m.corner f.2.2 ∧ m.corner f.2.2 ≠ m.corner f.1
/-- There is a place in line with no side. -/
theorem lookout (m : Mesh) (h : m.apart) : ∃ o : P, ∀ f ∈ m.faces, ¬ InLine o (m.corner f.1) (m.corner f.2.1) ∧ ¬ InLine o (m.corner f.2.1) (m.corner f.2.2) ∧ ¬ InLine o (m.corner f.2.2) (m.corner f.1) := by
  have : ∀ l : List (Nat × Nat × Nat), (∀ f ∈ l, f ∈ m.faces) → ∀ᶠ n : ℕ in atTop, ∀ f ∈ l, ¬ InLine ⟨n, n * n, n * n * n⟩ (m.corner f.1) (m.corner f.2.1) ∧
      ¬ InLine ⟨n, n * n, n * n * n⟩ (m.corner f.2.1) (m.corner f.2.2) ∧ ¬ InLine ⟨n, n * n, n * n * n⟩ (m.corner f.2.2) (m.corner f.1) := by
    intro l; induction l with
    | nil => intro _; simp
    | cons f l ih =>
      intro hl
      have a := h f (hl f (by simp))
      filter_upwards [ih fun g hg => hl g (by simp [hg]), off_line _ _ a.1, off_line _ _ a.2.1, off_line _ _ a.2.2] with n h0 h1 h2 h3
      intro g hg
      rcases List.mem_cons.1 hg with rfl | hg
      · exact ⟨h1, h2, h3⟩
      · exact h0 g hg
  obtain ⟨n, hn⟩ := (this m.faces fun _ h => h).exists
  exact ⟨_, hn⟩
theorem side_fair (o a b : P) (h : ¬ InLine o a b) : ∀ᵐ p : Fin 3 → ℝ, detV (away o (pt p)) (a.from (pt p)) (b.from (pt p)) ≠ 0 := by
  let u : V ℝ := ⟨(a.y - o.y) * (b.z - o.z) - (a.z - o.z) * (b.y - o.y), (a.z - o.z) * (b.x - o.x) - (a.x - o.x) * (b.z - o.z), (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)⟩
  have n : ¬ (u.x = 0 ∧ u.y = 0 ∧ u.z = 0) := fun ⟨h1, h2, h3⟩ => h ⟨by simp only [u] at h1; exact_mod_cast h1, by simp only [u] at h2; exact_mod_cast h2, by simp only [u] at h3; exact_mod_cast h3⟩
  filter_upwards [plane_null u n (u.x * o.x + u.y * o.y + u.z * o.z)] with p hp z
  apply hp
  have fr : ∀ a : P, a.from (pt p) = ⟨(a.x : ℝ) - p 0, (a.y : ℝ) - p 1, (a.z : ℝ) - p 2⟩ := fun _ => rfl
  rw [fr, fr] at z; simp only [detV, away, pt] at z
  simp only [u]; linear_combination z
/-- **From almost every point the ray away from `o` is fair**, if `o` is in line with no side. -/
theorem fair_almost (m : Mesh) (o : P) (h : ∀ f ∈ m.faces, ¬ InLine o (m.corner f.1) (m.corner f.2.1) ∧ ¬ InLine o (m.corner f.2.1) (m.corner f.2.2) ∧ ¬ InLine o (m.corner f.2.2) (m.corner f.1)) :
    ∀ᵐ p : Fin 3 → ℝ, m.fair (away o (pt p)) (pt p) := by
  have : ∀ f ∈ {f | f ∈ m.faces}, ∀ᵐ p : Fin 3 → ℝ, fairFace (away o (pt p)) ((m.corner f.1).from (pt p)) ((m.corner f.2.1).from (pt p)) ((m.corner f.2.2).from (pt p)) := by
    intro f hf
    obtain ⟨h1, h2, h3⟩ := h f hf
    generalize m.corner f.1 = a at *; generalize m.corner f.2.1 = b at *; generalize m.corner f.2.2 = c at *
    have fr : ∀ (a : P) (p : Fin 3 → ℝ), a.from (pt p) = ⟨(a.x : ℝ) - p 0, (a.y : ℝ) - p 1, (a.z : ℝ) - p 2⟩ := fun _ _ => rfl
    let u : V ℝ := ⟨(b.y - a.y) * (c.z - a.z) - (b.z - a.z) * (c.y - a.y), (b.z - a.z) * (c.x - a.x) - (b.x - a.x) * (c.z - a.z), (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)⟩
    by_cases n : u.x = 0 ∧ u.y = 0 ∧ u.z = 0
    · filter_upwards [side_fair o a b h1, side_fair o b c h2, side_fair o c a h3] with p p1 p2 p3
      refine ⟨p1, p2, p3, fun _ => ?_⟩
      -- A triangle that is a mere line: the three sides add up to nothing.
      have z : detV (away o (pt p)) (a.from (pt p)) (b.from (pt p)) + detV (away o (pt p)) (b.from (pt p)) (c.from (pt p)) + detV (away o (pt p)) (c.from (pt p)) (a.from (pt p)) = 0 := by
        obtain ⟨n1, n2, n3⟩ := n
        simp only [u] at n1 n2 n3
        rw [fr, fr, fr]; simp only [detV, away, pt]; linear_combination (p 0 - o.x) * n1 + (p 1 - o.y) * n2 + (p 2 - o.z) * n3
      exact ⟨fun ⟨k1, k2, k3⟩ => by linarith, fun ⟨k1, k2, k3⟩ => by linarith⟩
    · filter_upwards [side_fair o a b h1, side_fair o b c h2, side_fair o c a h3, plane_null u n (u.x * a.x + u.y * a.y + u.z * a.z)] with p p1 p2 p3 p4
      refine ⟨p1, p2, p3, fun z => (p4 ?_).elim⟩
      rw [fr, fr, fr] at z; simp only [detV] at z
      simp only [u]; linear_combination -z
  filter_upwards [(ae_ball_iff (List.finite_toSet m.faces).countable).2 this] with p hp f hf
  exact hp f hf
/-- A point from which a ray is fair is on no triangle. -/
theorem fair_off (m : Mesh) (d p : V ℝ) (h : m.fair d p) : ¬ m.skin p := by
  rintro ⟨f, hf, s, t, u, hs, ht, hu, one, e⟩
  obtain ⟨h1, h2, h3, h4⟩ := h f hf
  generalize m.corner f.1 = a at *; generalize m.corner f.2.1 = b at *; generalize m.corner f.2.2 = c at *
  have fr : ∀ (a : P) (p : V ℝ), a.from p = ⟨(a.x : ℝ) - p.x, (a.y : ℝ) - p.y, (a.z : ℝ) - p.z⟩ := fun _ _ => rfl
  rw [fr, fr, fr] at e; simp only [sub_zero] at e
  obtain ⟨x, y, z⟩ := p; simp only [V.mk.injEq] at e; obtain ⟨ex, ey, ez⟩ := e
  simp only [fr] at h1 h2 h3 h4
  have us : u = 1 - s - t := by linarith
  let D := d.x * ((b.y - a.y) * (c.z - a.z) - (b.z - a.z) * (c.y - a.y)) + d.y * ((b.z - a.z) * (c.x - a.x) - (b.x - a.x) * (c.z - a.z)) + d.z * ((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x) : ℝ)
  have e1 : detV d ⟨(a.x : ℝ) - x, (a.y : ℝ) - y, (a.z : ℝ) - z⟩ ⟨(b.x : ℝ) - x, (b.y : ℝ) - y, (b.z : ℝ) - z⟩ = u * D := by simp only [detV, D]; rw [ex, ey, ez, us]; ring
  have e2 : detV d ⟨(b.x : ℝ) - x, (b.y : ℝ) - y, (b.z : ℝ) - z⟩ ⟨(c.x : ℝ) - x, (c.y : ℝ) - y, (c.z : ℝ) - z⟩ = s * D := by simp only [detV, D]; rw [ex, ey, ez, us]; ring
  have e3 : detV d ⟨(c.x : ℝ) - x, (c.y : ℝ) - y, (c.z : ℝ) - z⟩ ⟨(a.x : ℝ) - x, (a.y : ℝ) - y, (a.z : ℝ) - z⟩ = t * D := by simp only [detV, D]; rw [ex, ey, ez, us]; ring
  have e4 : detV ⟨(a.x : ℝ) - x, (a.y : ℝ) - y, (a.z : ℝ) - z⟩ ⟨(b.x : ℝ) - x, (b.y : ℝ) - y, (b.z : ℝ) - z⟩ ⟨(c.x : ℝ) - x, (c.y : ℝ) - y, (c.z : ℝ) - z⟩ = 0 := by simp only [detV]; rw [ex, ey, ez, us]; ring
  rw [e1] at h1; rw [e2] at h2; rw [e3] at h3
  have h4 := h4 e4; rw [e1, e2, e3] at h4
  have s0 : 0 < s := lt_of_le_of_ne hs fun h => h2 (by rw [← h]; ring)
  have t0 : 0 < t := lt_of_le_of_ne ht fun h => h3 (by rw [← h]; ring)
  have u0 : 0 < u := lt_of_le_of_ne hu fun h => h1 (by rw [← h]; ring)
  rcases lt_trichotomy D 0 with k | k | k
  · exact h4.2 ⟨mul_neg_of_pos_of_neg u0 k, mul_neg_of_pos_of_neg s0 k, mul_neg_of_pos_of_neg t0 k⟩
  · exact h1 (by rw [k]; ring)
  · exact h4.1 ⟨mul_pos u0 k, mul_pos s0 k, mul_pos t0 k⟩

/-! ## The triangles part inside from outside -/
theorem open_region (R : Set E3) (o : IsOpen R) (c : Convex ℝ R) : Open (fun v : V ℝ => toE v ∈ R) where
  joined p d hp hq s h0 h1 := by
    have : toE (p.plus s d) = (1 - s) • toE p + s • toE (p.plus 1 d) := by ext i; fin_cases i <;> simp [toE, V.plus] <;> ring
    rw [this]; exact c hp hq (by linarith) h0 (by ring)
  round p u hp := by
    have cont : Continuous fun e : ℝ => toE (p.plus e u) := by
      have : (fun e : ℝ => toE (p.plus e u)) = fun e => toE p + e • toE u := by funext e; ext i; fin_cases i <;> simp [toE, V.plus]
      rw [this]; fun_prop
    have at0 : toE (p.plus 0 u) = toE p := by ext i; fin_cases i <;> simp [toE, V.plus]
    obtain ⟨r, r0, h⟩ := Metric.isOpen_iff.1 (o.preimage cont) 0 (by rw [mem_preimage, at0]; exact hp)
    exact ⟨r, r0, fun e e0 er => h (by rw [Metric.mem_ball, Real.dist_eq, sub_zero, abs_of_pos e0]; exact er)⟩
theorem toE_ofE (x : E3) : toE (ofE x) = x := by ext i; fin_cases i <;> simp [toE, ofE]
theorem skin_compact (m : Mesh) : IsCompact (setOf' m.skin) := by
  have e : setOf' m.skin = ⋃ f ∈ {f | f ∈ m.faces}, setOf' (onFace ((m.corner f.1).from ⟨0, 0, 0⟩) ((m.corner f.2.1).from ⟨0, 0, 0⟩) ((m.corner f.2.2).from ⟨0, 0, 0⟩)) := by
    ext x; simp [setOf', Mesh.skin]
  rw [e]
  refine (List.finite_toSet m.faces).isCompact_biUnion fun f _ => ?_
  generalize (m.corner f.1).from (⟨0, 0, 0⟩ : V ℝ) = a; generalize (m.corner f.2.1).from (⟨0, 0, 0⟩ : V ℝ) = b; generalize (m.corner f.2.2).from (⟨0, 0, 0⟩ : V ℝ) = c
  have : setOf' (onFace a b c) = (fun w : Fin 3 → ℝ => w 0 • toE a + w 1 • toE b + w 2 • toE c) '' stdSimplex ℝ (Fin 3) := by
    ext x; constructor
    · rintro ⟨s, t, u, hs, ht, hu, one, e⟩
      refine ⟨![s, t, u], ⟨fun i => by fin_cases i <;> [exact hs; exact ht; exact hu], by simp [Fin.sum_univ_three, one]⟩, ?_⟩
      rw [← toE_ofE x, e]; ext i; fin_cases i <;> simp [toE]
    · rintro ⟨w, ⟨pos, one⟩, rfl⟩
      rw [Fin.sum_univ_three] at one
      exact ⟨w 0, w 1, w 2, pos 0, pos 1, pos 2, one, by simp [ofE, toE]⟩
  rw [this]; exact (isCompact_stdSimplex ℝ (Fin 3)).image (by fun_prop)
/-- Round a point off the triangles is a ball without any. -/
theorem free_ball (m : Mesh) (x : E3) (h : ¬ m.skin (ofE x)) : ∃ r > 0, ∀ v : V ℝ, toE v ∈ Metric.ball x r → ¬ m.skin v := by
  obtain ⟨r, r0, h⟩ := Metric.isOpen_iff.1 (skin_compact m).isClosed.isOpen_compl x h
  exact ⟨r, r0, fun v hv s => h hv (by show m.skin (ofE (toE v)); rw [ofE_toE]; exact s)⟩
/-- **A point with a fair ray is material just when the ray leaves more often than it enters.** -/
theorem solid_counts (m : Mesh) (h : m.closed = true) (d p : V ℝ) (f : m.fair d p) : m.solid p ↔ 0 < m.winds d p := by
  constructor
  · intro s; by_contra n
    have off : ¬ m.skin (ofE (toE p)) := by rw [ofE_toE]; exact fair_off m d p f
    obtain ⟨r, r0, free⟩ := free_ball m (toE p) off
    exact air m h _ (open_region _ Metric.isOpen_ball (convex_ball _ r)) free p d (Metric.mem_ball_self r0) f (not_lt.1 n) p (Metric.mem_ball_self r0) s
  · intro s; exact counted_solid m p (.inr ⟨d, f, s⟩)
theorem fair_somewhere (m : Mesh) (ap : m.apart) (R : Set E3) (o : IsOpen R) (n : R.Nonempty) : ∃ x ∈ R, ∃ d, m.fair d (ofE x) := by
  obtain ⟨l, hl⟩ := lookout m ap
  have ae := (EuclideanSpace.volume_preserving_symm_measurableEquiv_toLp (Fin 3)).quasiMeasurePreserving.ae (fair_almost m l hl)
  by_contra no
  have : MeasureTheory.volume R = 0 := measure_mono_null (fun x hx => by
    simp only [mem_compl_iff, mem_ofPred_eq]; exact fun k => no ⟨x, hx, _, k⟩) ae
  exact (o.measure_pos MeasureTheory.volume n).ne' this
/-- **The triangles part inside from outside**: the skin of the solid is nowhere but on them. -/
theorem mesh_skin (m : Mesh) (h : m.closed = true) (ap : m.apart) (v : V ℝ) (s : Skin m.solid v) : m.skin v := by
  by_contra off
  rw [← ofE_toE v] at off
  obtain ⟨r, r0, free⟩ := free_ball m (toE v) off
  obtain ⟨x, hx, d, f⟩ := fair_somewhere m ap (Metric.ball (toE v) r) Metric.isOpen_ball ⟨_, Metric.mem_ball_self r0⟩
  have reg := open_region _ (Metric.isOpen_ball (x := toE v) (ε := r)) (convex_ball _ r)
  obtain ⟨⟨a, ha, da⟩, b, hb, db⟩ := s r r0
  have inb : ∀ w : V ℝ, dist v w < r * r → toE w ∈ Metric.ball (toE v) r := by
    intro w k; rw [Metric.mem_ball, _root_.dist_comm]; exact (nearer_real r0.le).1 (by rw [ofE_toE, ofE_toE]; exact k)
  have xr : toE (ofE x) ∈ Metric.ball (toE v) r := by rw [toE_ofE]; exact hx
  by_cases k : 0 < m.winds d (ofE x)
  · exact hb (full m h _ reg free (ofE x) d xr f k b (inb b db))
  · exact air m h _ reg free (ofE x) d xr f (not_lt.1 k) a (inb a da) ha

/-! ## Far away is air, and the volume -/
/-- What a number of the count is, almost everywhere on a region without triangles. -/
theorem count_even (m : Mesh) (h : m.closed = true) (o : P) (fa : ∀ᵐ p : Fin 3 → ℝ, m.fair (away o (pt p)) (pt p)) (R : V ℝ → Prop) (reg : Open R) (free : ∀ p, R p → ¬ m.skin p)
    (w e : V ℝ) (hw : R w) (fw : m.fair e w) : ∀ᵐ p : Fin 3 → ℝ, R (pt p) → m.winds (away o (pt p)) (pt p) = m.winds e w := by
  filter_upwards [fa] with p fp hp
  exact winds_all m h R reg free w e hw fw _ _ hp fp
/-- A half of space has no end. -/
theorem half_endless (g : E3 →L[ℝ] ℝ) (k : ℝ) (x : E3) (hx : k < g x) : MeasureTheory.volume {x : E3 | k < g x} = ⊤ := by
  have big : ∀ r : ℝ, 0 < r → ∃ c, Metric.ball c r ⊆ {x : E3 | k < g x} := by
    intro r r0
    by_cases z : ∀ u, g u = 0
    · exact ⟨x, fun y _ => by show k < g y; rw [z y, ← z x]; exact hx⟩
    · push Not at z; obtain ⟨u, hu⟩ := z
      refine ⟨x + ((‖g‖ * r) / g u) • u, fun y hy => ?_⟩
      have e : g (x + ((‖g‖ * r) / g u) • u) = g x + ‖g‖ * r := by rw [map_add, map_smul, smul_eq_mul, div_mul_cancel₀ _ hu]
      have l := g.le_opNorm (y - (x + ((‖g‖ * r) / g u) • u))
      rw [map_sub, e, Real.norm_eq_abs] at l
      have n : ‖y - (x + ((‖g‖ * r) / g u) • u)‖ ≤ r := by rw [← dist_eq_norm]; exact (Metric.mem_ball.1 hy).le
      have := (abs_le.1 (l.trans (mul_le_mul_of_nonneg_left n (norm_nonneg g)))).1
      show k < g y; linarith
  by_contra fin
  let M := (MeasureTheory.volume {x : E3 | k < g x}).toReal
  have M0 : 0 ≤ M := ENNReal.toReal_nonneg
  obtain ⟨c, hc⟩ := big (M + 1) (by linarith)
  have l := ENNReal.toReal_mono fin (measure_mono (μ := MeasureTheory.volume) hc)
  rw [EuclideanSpace.volume_ball_fin_three, ENNReal.toReal_mul, ENNReal.toReal_pow, ENNReal.toReal_ofReal (by linarith), ENNReal.toReal_ofReal (by positivity)] at l
  have p3 := Real.two_le_pi
  have c1 : M + 1 ≤ (M + 1) ^ 3 := by nlinarith [mul_nonneg M0 M0, mul_nonneg (mul_nonneg M0 M0) M0]
  have c2 : (M + 1) ^ 3 * 1 ≤ (M + 1) ^ 3 * (Real.pi * 4 / 3) := mul_le_mul_of_nonneg_left (by linarith) (by linarith)
  change _ ≤ M at l; linarith
/-- Far away the count is nothing: it is the same on a whole half of space and adds up to something finite. -/
theorem far_none (m : Mesh) (h : m.closed = true) (ap : m.apart) (g : E3 →L[ℝ] ℝ) (k : ℝ) (free : ∀ x : E3, k < g x → ¬ m.skin (ofE x))
    (x : V ℝ) (hx : k < g (toE x)) (d : V ℝ) (f : m.fair d x) : m.winds d x = 0 := by
  let R : Set E3 := {x | k < g x}
  have reg := open_region R (isOpen_lt continuous_const g.continuous) (convex_halfSpace_gt g.isLinear k)
  have free' : ∀ v : V ℝ, toE v ∈ R → ¬ m.skin v := fun v hv => by rw [← ofE_toE v]; exact free _ hv
  by_contra some
  obtain ⟨o, ho⟩ := lookout m ap
  have ev := count_even m h o (fair_almost m o ho) _ reg free' x d hx f
  have i := (winds_share m o).1
  let T : Set (Fin 3 → ℝ) := {p | toE (pt p) ∈ R}
  have small : MeasureTheory.volume T ≠ ⊤ := by
    have fin := i.measure_norm_ge_lt_top (ε := 1) zero_lt_one
    refine ne_top_of_le_ne_top fin.ne (measure_mono_ae ?_)
    filter_upwards [ev] with p hp hT
    have : m.winds (away o (pt p)) (pt p) = m.winds d x := hp hT
    show (1 : ℝ) ≤ ‖((m.winds (away o (pt p)) (pt p) : ℤ) : ℝ)‖
    rw [this, Real.norm_eq_abs, ← Int.cast_abs]; exact_mod_cast Int.one_le_abs some
  have same : MeasureTheory.volume T = MeasureTheory.volume R := by
    have mp := EuclideanSpace.volume_preserving_symm_measurableEquiv_toLp (Fin 3)
    rw [← mp.measure_preimage_equiv]; congr 1; ext x
    show toE (pt _) ∈ R ↔ x ∈ R
    rw [show toE (pt ((MeasurableEquiv.toLp 2 (Fin 3 → ℝ)).symm x)) = x from toE_ofE x]
  rw [same] at small
  exact small (half_endless g k _ hx)
/-- **Far away is air**: a half of space without a triangle in it holds nothing. -/
theorem far_air (m : Mesh) (h : m.closed = true) (ap : m.apart) (g : E3 →L[ℝ] ℝ) (k : ℝ) (free : ∀ x : E3, k < g x → ¬ m.skin (ofE x)) (x : E3) (hx : k < g x) : ¬ m.solid (ofE x) := by
  have oR : IsOpen {x | k < g x} := isOpen_lt continuous_const g.continuous
  have reg := open_region _ oR (convex_halfSpace_gt g.isLinear k)
  obtain ⟨w, hw, d, fw⟩ := fair_somewhere m ap _ oR ⟨x, hx⟩
  have hw' : k < g (toE (ofE w)) := by rw [toE_ofE]; exact hw
  exact air m h _ reg (fun v hv => by rw [← ofE_toE v]; exact free _ hv) (ofE w) d hw' fw (far_none m h ap g k free _ hw' d fw).le (ofE x) (by rw [toE_ofE]; exact hx)
/-- **The volume that the checker adds up is the volume of the inside**, if the mesh goes round no place twice nor inside out. -/
theorem mesh_volume (m : Mesh) (h : m.closed = true) (ap : m.apart) (once : ∀ d p : V ℝ, m.fair d p → m.winds d p = 0 ∨ m.winds d p = 1) :
    vol m.solid = (m.volume6 ⟨0, 0, 0⟩ : ℝ) / 6 := by
  classical
  obtain ⟨o, ho⟩ := lookout m ap
  have fa := fair_almost m o ho
  let S : Set (Fin 3 → ℝ) := {p | m.solid (pt p)}
  have i := (winds_share m o).1
  have e : (fun p : Fin 3 → ℝ => (m.winds (away o (pt p)) (pt p) : ℝ)) =ᵐ[MeasureTheory.volume] S.indicator fun _ => 1 := by
    filter_upwards [fa] with p fp
    have c := solid_counts m h _ _ fp
    by_cases s : p ∈ S
    · have := c.1 s; rw [indicator_of_mem s]; rcases once _ _ fp with k | k <;> rw [k] at this ⊢ <;> simp_all
    · have := fun q => s (c.2 q); rw [indicator_of_notMem s]; rcases once _ _ fp with k | k <;> rw [k] at this ⊢ <;> simp_all
  have ms : NullMeasurableSet S := by
    have a : NullMeasurableSet {p : Fin 3 → ℝ | (m.winds (away o (pt p)) (pt p) : ℝ) = 1} := i.aestronglyMeasurable.aemeasurable.nullMeasurableSet_preimage (measurableSet_singleton 1)
    refine a.congr ?_
    filter_upwards [e] with p hp
    apply propext
    show (m.winds (away o (pt p)) (pt p) : ℝ) = 1 ↔ p ∈ S
    rw [hp]; by_cases s : p ∈ S <;> simp [s]
  have v := winds_volume m h o
  rw [integral_congr_ae e, integral_indicator₀ ms, setIntegral_const, smul_eq_mul, mul_one] at v
  exact v

/-! ## A check in whole ticks that is enough -/
/-- Six times what the corner from `v` to the triangle holds: above zero on the inner side of it. -/
def P.inner (a b c v : P) : Int := det (a.sub v) (b.sub v) (c.sub v)
/-- **A mesh without a dent**: seen from `q` every triangle turns against the clock, every corner is on the inner side of every triangle or in its plane, and one
ray from `q` leaves once. -/
def Mesh.bulges (m : Mesh) (d q : P) : Bool := m.closed && m.fairAt d q && m.windsAt d q == 1 && m.faces.all fun f =>
  decide (0 < P.inner (m.corner f.1) (m.corner f.2.1) (m.corner f.2.2) q) && m.faces.all fun g =>
    decide (0 ≤ P.inner (m.corner f.1) (m.corner f.2.1) (m.corner f.2.2) (m.corner g.1)) &&
    decide (0 ≤ P.inner (m.corner f.1) (m.corner f.2.1) (m.corner f.2.2) (m.corner g.2.1)) &&
    decide (0 ≤ P.inner (m.corner f.1) (m.corner f.2.1) (m.corner f.2.2) (m.corner g.2.2))
noncomputable def innerV (a b c : P) (v : V ℝ) : ℝ := detV (a.from v) (b.from v) (c.from v)
theorem inner_v (a b c q : P) : innerV a b c (q.v : V ℝ) = (P.inner a b c q : ℝ) := by
  unfold innerV P.inner; rw [from_sub, from_sub, from_sub, det_v]
theorem from_real (a : P) (p : V ℝ) : a.from p = ⟨(a.x : ℝ) - p.x, (a.y : ℝ) - p.y, (a.z : ℝ) - p.z⟩ := rfl
/-- It changes evenly, so on a triangle it lies between what it is at the corners. -/
theorem inner_mix (a b c : P) (x y z v : V ℝ) (s t u : ℝ) (one : s + t + u = 1) (e : v = ⟨s*x.x + t*y.x + u*z.x, s*x.y + t*y.y + u*z.y, s*x.z + t*y.z + u*z.z⟩) :
    innerV a b c v = s * innerV a b c x + t * innerV a b c y + u * innerV a b c z := by
  have : u = 1 - s - t := by linarith
  subst this; subst e; simp only [innerV, from_real, detV]; ring
/-- **What passes counts every point once or not at all.** -/
theorem bulges_once (m : Mesh) (d q : P) (k : m.bulges d q = true) (e p : V ℝ) (f : m.fair e p) : m.winds e p = 0 ∨ m.winds e p = 1 := by
  simp only [Mesh.bulges, Bool.and_eq_true, List.all_eq_true, decide_eq_true_eq, beq_iff_eq] at k
  obtain ⟨⟨⟨h, fq⟩, wq⟩, al⟩ := k
  have ap : m.apart := by
    intro f hf
    have := (al f hf).1
    refine ⟨fun e => ?_, fun e => ?_, fun e => ?_⟩ <;> rw [e] at this <;> simp only [P.inner, det] at this <;> ring_nf at this <;> exact lt_irrefl _ this
  have seen : ∀ v : V ℝ, m.skin v → ∀ f ∈ m.faces, 0 ≤ innerV (m.corner f.1) (m.corner f.2.1) (m.corner f.2.2) v := by
    rintro v ⟨g, hg, s, t, u, hs, ht, hu, one, e⟩ f hf
    have a := (al f hf).2 g hg
    have z : ∀ a : P, a.from (⟨0, 0, 0⟩ : V ℝ) = a.v := fun a => by rw [from_real]; simp only [sub_zero]; rfl
    rw [z, z, z] at e
    rw [inner_mix _ _ _ _ _ _ v s t u one e, inner_v, inner_v, inner_v]
    have a1 : (0:ℝ) ≤ P.inner (m.corner f.1) (m.corner f.2.1) (m.corner f.2.2) (m.corner g.1) := by exact_mod_cast a.1.1
    have a2 : (0:ℝ) ≤ P.inner (m.corner f.1) (m.corner f.2.1) (m.corner f.2.2) (m.corner g.2.1) := by exact_mod_cast a.1.2
    have a3 : (0:ℝ) ≤ P.inner (m.corner f.1) (m.corner f.2.1) (m.corner f.2.2) (m.corner g.2.2) := by exact_mod_cast a.2
    positivity
  -- On the inner side of all triangles the count is that of `q`.
  by_cases ins : ∀ f ∈ m.faces, 0 < innerV (m.corner f.1) (m.corner f.2.1) (m.corner f.2.2) p
  · right
    have reg : Open fun v : V ℝ => ∀ f ∈ m.faces, 0 < innerV (m.corner f.1) (m.corner f.2.1) (m.corner f.2.2) v := by
      refine ⟨fun p d hp hq s h0 h1 f hf => ?_, fun p u hp => ?_⟩
      · have e : innerV (m.corner f.1) (m.corner f.2.1) (m.corner f.2.2) (p.plus s d) =
            (1 - s) * innerV (m.corner f.1) (m.corner f.2.1) (m.corner f.2.2) p + s * innerV (m.corner f.1) (m.corner f.2.1) (m.corner f.2.2) (p.plus 1 d) := by
          simp only [innerV, from_real, detV, V.plus]; ring
        rw [e]
        rcases h0.eq_or_lt with z | z
        · rw [← z]; simpa using hp f hf
        · have := mul_pos z (hq f hf); have := mul_nonneg (by linarith : 0 ≤ 1 - s) (hp f hf).le; linarith
      · refine a_while m.faces (fun f e => 0 < innerV (m.corner f.1) (m.corner f.2.1) (m.corner f.2.2) (p.plus e u)) fun f hf => ?_
        have h0 := hp f hf
        let D := innerV (m.corner f.1) (m.corner f.2.1) (m.corner f.2.2) (p.plus 1 u) - innerV (m.corner f.1) (m.corner f.2.1) (m.corner f.2.2) p
        refine ⟨innerV (m.corner f.1) (m.corner f.2.1) (m.corner f.2.2) p / (|D| + 1), by positivity, fun e e0 e1 => ?_⟩
        have l : innerV (m.corner f.1) (m.corner f.2.1) (m.corner f.2.2) (p.plus e u) = innerV (m.corner f.1) (m.corner f.2.1) (m.corner f.2.2) p + e * D := by
          simp only [D, innerV, from_real, detV, V.plus]; ring
        rw [lt_div_iff₀ (by positivity)] at e1
        have := mul_le_mul_of_nonneg_left (neg_abs_le D) e0.le
        rw [l]; linarith
    have free : ∀ v : V ℝ, (∀ f ∈ m.faces, 0 < innerV (m.corner f.1) (m.corner f.2.1) (m.corner f.2.2) v) → ¬ m.skin v := by
      rintro v hv ⟨f, hf, s, t, u, hs, ht, hu, one, e⟩
      have := hv f hf
      have z : ∀ a : P, a.from (⟨0, 0, 0⟩ : V ℝ) = a.v := fun a => by rw [from_real]; simp only [sub_zero]; rfl
      rw [z, z, z] at e
      rw [inner_mix _ _ _ _ _ _ v s t u one e] at this
      simp only [innerV, from_real, detV, P.v] at this; ring_nf at this; exact lt_irrefl _ this
    rw [winds_all m h _ reg free (q.v) (d.v) (fun f hf => by rw [inner_v]; exact_mod_cast (al f hf).1) (fair_at m d q fq) p e ins f, winds_at]; exact wq
  · left
    push Not at ins
    obtain ⟨g, hg, le⟩ := ins
    -- A little further from `q` the point is beyond the plane of that triangle, and counts the same.
    obtain ⟨s, s0, near⟩ := winds_near m e p (p.plus (-1) q.v) f
    obtain ⟨f', same⟩ := near (s / 2) (by linarith) (by linarith)
    rw [← same]
    have qi : (0:ℝ) < innerV (m.corner g.1) (m.corner g.2.1) (m.corner g.2.2) q.v := by rw [inner_v]; exact_mod_cast (al g hg).1
    have out : innerV (m.corner g.1) (m.corner g.2.1) (m.corner g.2.2) (p.plus (s / 2) (p.plus (-1) q.v)) < 0 := by
      have : innerV (m.corner g.1) (m.corner g.2.1) (m.corner g.2.2) (p.plus (s / 2) (p.plus (-1) q.v)) =
          (1 + s / 2) * innerV (m.corner g.1) (m.corner g.2.1) (m.corner g.2.2) p - s / 2 * innerV (m.corner g.1) (m.corner g.2.1) (m.corner g.2.2) q.v := by
        simp only [innerV, from_real, detV, V.plus]; ring
      rw [this]
      have a := mul_pos (by linarith : 0 < s / 2) qi
      have b := mul_nonneg (by linarith : 0 ≤ 1 + s / 2) (neg_nonneg.2 le)
      linarith
    have sees := fun v hv => seen v hv g hg
    generalize m.corner g.1 = a at *; generalize m.corner g.2.1 = b at *; generalize m.corner g.2.2 = c at *
    let n : E3 := !₂[((b.y - a.y) * (c.z - a.z) - (b.z - a.z) * (c.y - a.y) : ℝ), ((b.z - a.z) * (c.x - a.x) - (b.x - a.x) * (c.z - a.z) : ℝ), ((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x) : ℝ)]
    have gv : ∀ v : V ℝ, innerSL ℝ n (toE v) = innerV a b c ⟨0, 0, 0⟩ - innerV a b c v := by
      intro v; simp [n, toE, innerV, from_real, detV, Fin.sum_univ_three, PiLp.inner_apply]; ring
    refine far_none m h ap (innerSL ℝ n) (innerV a b c ⟨0, 0, 0⟩) (fun x hx sk => ?_) _ (by rw [gv]; linarith) e f'
    have := sees _ sk
    rw [← toE_ofE x, gv] at hx; linarith
/-- **For such a mesh the number the checker adds up is the volume of its solid**, with nothing left to assume. -/
theorem bulges_volume (m : Mesh) (d q : P) (k : m.bulges d q = true) : vol m.solid = (m.volume6 ⟨0, 0, 0⟩ : ℝ) / 6 := by
  have k' := k
  simp only [Mesh.bulges, Bool.and_eq_true, List.all_eq_true, decide_eq_true_eq, beq_iff_eq] at k'
  refine mesh_volume m k'.1.1.1 (fun f hf => ?_) (bulges_once m d q k)
  have := (k'.2 f hf).1
  refine ⟨fun e => ?_, fun e => ?_, fun e => ?_⟩ <;> rw [e] at this <;> simp only [P.inner, det] at this <;> ring_nf at this <;> exact lt_irrefl _ this
/-- **A known answer**: the corner of a cube of ten ticks holds a thousand sixths of a cubic tick. -/
theorem corner_holds : vol (Mesh.solid ⟨#[⟨0, 0, 0⟩, ⟨10, 0, 0⟩, ⟨0, 10, 0⟩, ⟨0, 0, 10⟩], [(0, 2, 1), (0, 1, 3), (0, 3, 2), (1, 2, 3)]⟩) = 1000 / 6 := by
  rw [bulges_volume _ ⟨3, 4, 6⟩ ⟨1, 1, 1⟩ (by decide), show Mesh.volume6 _ ⟨0, 0, 0⟩ = 1000 by decide]; norm_num
/-- **A false neighbour**: the same triangles named twice. The solid is as it was and the sum is twice as much, so the check refuses it. -/
theorem twice_refused : let m : Mesh := ⟨#[⟨0, 0, 0⟩, ⟨10, 0, 0⟩, ⟨0, 10, 0⟩, ⟨0, 0, 10⟩], [(0, 2, 1), (0, 1, 3), (0, 3, 2), (1, 2, 3), (0, 2, 1), (0, 1, 3), (0, 3, 2), (1, 2, 3)]⟩
    m.closed = true ∧ m.volume6 ⟨0, 0, 0⟩ = 2000 ∧ m.bulges ⟨3, 4, 6⟩ ⟨1, 1, 1⟩ = false := by decide
end Geo

#print axioms Geo.plane_null
#print axioms Geo.soon_not
#print axioms Geo.off_line
#print axioms Geo.lookout
#print axioms Geo.side_fair
#print axioms Geo.fair_almost
#print axioms Geo.fair_off
#print axioms Geo.open_region
#print axioms Geo.toE_ofE
#print axioms Geo.skin_compact
#print axioms Geo.free_ball
#print axioms Geo.solid_counts
#print axioms Geo.fair_somewhere
#print axioms Geo.mesh_skin
#print axioms Geo.count_even
#print axioms Geo.half_endless
#print axioms Geo.far_none
#print axioms Geo.far_air
#print axioms Geo.mesh_volume
#print axioms Geo.inner_v
#print axioms Geo.from_real
#print axioms Geo.inner_mix
#print axioms Geo.bulges_once
#print axioms Geo.bulges_volume
#print axioms Geo.corner_holds
#print axioms Geo.twice_refused
