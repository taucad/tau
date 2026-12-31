import Mathlib.Analysis.Complex.Exponential
import Mathlib.Analysis.Real.Pi.Bounds
import Mathlib.Analysis.SpecialFunctions.Complex.Arg
import Mathlib.Analysis.SpecialFunctions.Log.Basic
import Mathlib.Analysis.Calculus.Deriv.MeanValue
import RealRoots
import Match
/-! What the claims about `.field` models and about their triangles assume of sines, angles, powers of e and logarithms
(`Curves`) is so for the real numbers. So what the app calls proved is about real points and real sliders. -/
namespace Geo

/-- What starts at nothing and never falls is never below nothing. -/
theorem from_zero {f g : ℝ → ℝ} (d : ∀ x, HasDerivAt f (g x) x) (z : f 0 = 0) (h : ∀ x, 0 ≤ x → 0 ≤ g x) (x : ℝ) (hx : 0 ≤ x) : 0 ≤ f x := by
  have m : MonotoneOn f (Set.Ici 0) := monotoneOn_of_deriv_nonneg (convex_Ici 0)
    (fun y _ => (d y).continuousAt.continuousWithinAt) (fun y _ => (d y).differentiableAt.differentiableWithinAt)
    (fun y hy => by rw [interior_Ici] at hy; rw [(d y).deriv]; exact h y (le_of_lt hy))
  have := m (Set.mem_Ici.2 le_rfl) (Set.mem_Ici.2 hx) hx
  rwa [z] at this

/-- The start of the series of a sine and of a cosine, as many steps. -/
noncomputable def sines (n : Nat) (x : ℝ) : ℝ := ∑ i ∈ Finset.range n, (-1) ^ i * x ^ (2 * i + 1) / (2 * i + 1).factorial
noncomputable def cosines (n : Nat) (x : ℝ) : ℝ := ∑ i ∈ Finset.range n, (-1) ^ i * x ^ (2 * i) / (2 * i).factorial

theorem power_deriv (c : ℝ) (k : Nat) (x : ℝ) : HasDerivAt (fun x => c * x ^ (k + 1) / (k + 1).factorial) (c * x ^ k / k.factorial) x := by
  have h := ((hasDerivAt_pow (k + 1) x).const_mul c).div_const ((k + 1).factorial : ℝ)
  convert h using 1
  rw [Nat.factorial_succ, Nat.cast_mul]; push_cast
  have : (k.factorial : ℝ) ≠ 0 := by positivity
  have : ((k : ℝ) + 1) ≠ 0 := by positivity
  field_simp
theorem sines_deriv (n : Nat) (x : ℝ) : HasDerivAt (sines n) (cosines n x) x := by
  induction n with
  | zero =>
    have a : sines 0 = fun _ => 0 := by funext y; simp [sines]
    have b : cosines 0 x = 0 := by simp [cosines]
    rw [a, b]; exact hasDerivAt_const x (0 : ℝ)
  | succ n h =>
    have := h.add (power_deriv ((-1) ^ n) (2 * n) x)
    convert this using 1
    · funext y; simp [sines, Finset.sum_range_succ]
    · simp [cosines, Finset.sum_range_succ]
theorem cosines_deriv (n : Nat) (x : ℝ) : HasDerivAt (cosines (n + 1)) (-sines n x) x := by
  induction n with
  | zero =>
    have a : cosines (0 + 1) = fun _ => 1 := by funext y; simp [cosines]
    have b : -sines 0 x = 0 := by simp [sines]
    rw [a, b]; exact hasDerivAt_const x (1 : ℝ)
  | succ n h =>
    have := h.add (power_deriv ((-1) ^ (n + 1)) (2 * n + 1) x)
    convert this using 1
    · funext y; rw [cosines, Finset.sum_range_succ]; rfl
    · simp only [sines, Finset.sum_range_succ, pow_succ]; ring
theorem sines_zero (n : Nat) : sines n 0 = 0 := by simp [sines]
theorem cosines_zero (n : Nat) : cosines (n + 1) 0 = 1 := by
  rw [cosines, Finset.sum_range_succ']; simp

/-- The series is above and below in turn. -/
theorem series (n : Nat) : (∀ x, 0 ≤ x → 0 ≤ (-1) ^ (n + 1) * (Real.sin x - sines (n + 1) x)) ∧ ∀ x, 0 ≤ x → 0 ≤ (-1) ^ n * (cosines (n + 1) x - Real.cos x) := by
  have next : ∀ n, (∀ x, 0 ≤ x → 0 ≤ (-1) ^ n * (cosines (n + 1) x - Real.cos x)) → ∀ x, 0 ≤ x → 0 ≤ (-1) ^ (n + 1) * (Real.sin x - sines (n + 1) x) := by
    intro n h
    refine from_zero (g := fun x => (-1) ^ (n + 1) * (Real.cos x - cosines (n + 1) x)) (fun x => ((Real.hasDerivAt_sin x).sub (sines_deriv (n + 1) x)).const_mul _) (by simp [sines_zero]) ?_
    intro x hx; have := h x hx; rw [pow_succ]; linarith
  have turn : ∀ n, (∀ x, 0 ≤ x → 0 ≤ (-1) ^ n * (Real.sin x - sines n x)) → ∀ x, 0 ≤ x → 0 ≤ (-1) ^ n * (cosines (n + 1) x - Real.cos x) := by
    intro n h
    refine from_zero (g := fun x => (-1) ^ n * (-sines n x - -Real.sin x)) (fun x => ((cosines_deriv n x).sub (Real.hasDerivAt_cos x)).const_mul _) (by simp [cosines_zero]) ?_
    intro x hx; have := h x hx; linarith
  induction n with
  | zero =>
    have : ∀ x : ℝ, 0 ≤ x → 0 ≤ (-1) ^ 0 * (cosines (0 + 1) x - Real.cos x) := fun x _ => by simp [cosines, Real.cos_le_one]
    exact ⟨next 0 this, this⟩
  | succ n h => exact ⟨next (n + 1) (turn (n + 1) h.1), turn (n + 1) h.1⟩

theorem start_sine (r : ℝ) : sinStart r = sines 6 r := by
  simp only [sines, Finset.sum_range_succ, Finset.sum_range_zero, Nat.factorial]
  show r * (1 - r * r / 6 * (1 - r * r / 20 * (1 - r * r / 42 * (1 - r * r / 72 * (1 - r * r / 110))))) = _
  push_cast; ring
theorem start_exp (x : ℝ) : expStart x = ∑ i ∈ Finset.range 13, x ^ i / i.factorial := by
  simp only [Finset.sum_range_succ, Finset.sum_range_zero, Nat.factorial]
  show 1 + x * (1 + x / 2 * (1 + x / 3 * (1 + x / 4 * (1 + x / 5 * (1 + x / 6 * (1 + x / 7 * (1 + x / 8 * (1 + x / 9 * (1 + x / 10 * (1 + x / 11 * (1 + x / 12))))))))))) = _
  push_cast; ring

/-- A degree in radians. -/
noncomputable def degreeR : ℝ := Real.pi / 180
noncomputable def sinR (x : ℝ) : ℝ := Real.sin (x * degreeR)
theorem degree_pos : 0 < degreeR := by have := Real.pi_pos; unfold degreeR; positivity
theorem quarter (x : ℝ) : (x + 90) * degreeR = x * degreeR + Real.pi / 2 := by unfold degreeR; ring
theorem opposite (x : ℝ) : (x + 180) * degreeR = x * degreeR + Real.pi := by unfold degreeR; ring
theorem cos_real (x : ℝ) : sinR (x + 90) = Real.cos (x * degreeR) := by rw [sinR, quarter, Real.sin_add_pi_div_two]
theorem turned_back (a : ℝ) : a / degreeR * degreeR = a := div_mul_cancel₀ a degree_pos.ne'
theorem sine_low (x : ℝ) (h : 0 ≤ x) : sinStart (x * degreeR) ≤ sinR x := by
  have := (series 5).1 (x * degreeR) (mul_nonneg h degree_pos.le)
  rw [start_sine, sinR]; norm_num at this; linarith
theorem sine_high (x : ℝ) (h : 0 ≤ x) (h9 : x ≤ 90) : sinR x * 16777216 ≤ sinStart (x * degreeR) * 16777216 + 1 := by
  have r0 := mul_nonneg h degree_pos.le
  have r1 : x * degreeR ≤ 1.5708 := by
    have := Real.pi_lt_d6
    calc x * degreeR ≤ 90 * degreeR := mul_le_mul_of_nonneg_right h9 degree_pos.le
      _ = Real.pi / 2 := by unfold degreeR; ring
      _ ≤ 1.5708 := by linarith
  have := (series 6).1 _ r0
  have e : sines (6 + 1) (x * degreeR) = sines 6 (x * degreeR) + (x * degreeR) ^ 13 / 6227020800 := by
    rw [sines, Finset.sum_range_succ]; norm_num [sines, Nat.factorial]
  have p := pow_le_pow_left₀ r0 r1 13
  have p2 : (1.5708 : ℝ) ^ 13 * 16777216 ≤ 6227020800 := by norm_num
  rw [e] at this; rw [start_sine, sinR]; norm_num at this
  linarith
theorem exp_low_real (x : ℝ) (h : 0 ≤ x) : expStart x ≤ Real.exp x := by rw [start_exp]; exact Real.sum_le_exp_of_nonneg h 13
theorem exp_high_real (x : ℝ) (h : 0 ≤ x) (h1 : x ≤ 1) : Real.exp x * 2147483648 ≤ expStart x * 2147483648 + 1 := by
  have b := Real.exp_bound' h h1 (n := 13) (by norm_num)
  have p := pow_le_one₀ (n := 13) h h1
  rw [start_exp]; norm_num [Nat.factorial] at b ⊢
  linarith
noncomputable def angleR (y x : ℝ) : ℝ := Complex.arg ⟨x, y⟩ / degreeR
theorem long_real (y x : ℝ) : ‖(⟨x, y⟩ : ℂ)‖ = Real.sqrt (y * y + x * x) := by rw [Complex.norm_def, Complex.normSq_mk, add_comm]
theorem angle_sine (y x : ℝ) : y = Real.sqrt (y * y + x * x) * sinR (angleR y x) := by
  rw [← long_real, sinR, angleR, turned_back, Complex.norm_mul_sin_arg]
theorem angle_cosine (y x : ℝ) : x = Real.sqrt (y * y + x * x) * sinR (angleR y x + 90) := by
  rw [← long_real, cos_real, angleR, turned_back, Complex.norm_mul_cos_arg]
theorem half_turn : (180 : ℝ) * degreeR = Real.pi := by unfold degreeR; ring

/-- **The real numbers have all that the claims assume.** -/
noncomputable instance : Curves ℝ where
  floor x := ⌊x⌋
  floor_le := Int.floor_le
  lt_floor := Int.lt_floor_add_one
  sin := sinR
  sin_half x := by show sinR (x + 180) = -sinR x; rw [sinR, opposite, Real.sin_add_pi]; rfl
  sin_neg x := by show sinR (-x) = -sinR x; rw [sinR, neg_mul, Real.sin_neg]; rfl
  sin_mono x y a h b := by
    have a : (-90 : ℝ) ≤ x := by simpa using a
    have b : y ≤ (90 : ℝ) := by simpa using b
    have d := degree_pos; have e := half_turn
    exact Real.sin_le_sin_of_le_of_le_pi_div_two (by nlinarith) (by nlinarith) (mul_le_mul_of_nonneg_right h d.le)
  sin_pos x h g := by
    have g : x < (180 : ℝ) := by simpa using g
    exact Real.sin_pos_of_pos_of_lt_pi (mul_pos h degree_pos) (by rw [← half_turn]; exact mul_lt_mul_of_pos_right g degree_pos)
  sin_sub x y := by
    show sinR (x - y) = sinR x * sinR (y + 90) - sinR (x + 90) * sinR y
    rw [cos_real, cos_real, sinR, sub_mul, Real.sin_sub]; rfl
  degree := degreeR
  degree_low := by show (74961320 : ℝ) ≤ degreeR * 4294967296; have := Real.pi_gt_d20; unfold degreeR; linarith
  degree_high := by show degreeR * 4294967296 ≤ (74961321 : ℝ); have := Real.pi_lt_d20; unfold degreeR; linarith
  sin_low x h _ := sine_low x h
  sin_high x h g := sine_high x h (by simpa using g)
  angle := angleR
  angle_low y x := by
    show -(180 : ℝ) ≤ angleR y x
    rw [angleR, le_div_iff₀ degree_pos, neg_mul, half_turn]; exact (Complex.neg_pi_lt_arg _).le
  angle_high y x := by
    show angleR y x ≤ (180 : ℝ)
    rw [angleR, div_le_iff₀ degree_pos, half_turn]; exact Complex.arg_le_pi _
  angle_y := angle_sine
  angle_x := angle_cosine
  exp := Real.exp
  exp_add := Real.exp_add
  exp_pos := Real.exp_pos
  exp_mono _ _ h := Real.exp_lt_exp.2 h
  exp_low x h _ := exp_low_real x h
  exp_high x h g := exp_high_real x h g
  ln := Real.log
  exp_ln _ h := Real.exp_log h

/-- A claim about a formula that passes is so at every point of real space and for every real position of the sliders. -/
theorem kept_real (k : Kind) (m : Model) (r : Region) (z : r.sane) (sliders : Box) (s t : Tree) (h : k.check m r sliders s t = true) :
    k.means (K := ℝ) m r sliders := promise_kept k m r z sliders s t h
theorem broken_real (k : Kind) (m : Model) (r : Region) (sliders : Box) (q : Array Int) (h : k.broken m r sliders q = true) :
    ¬ k.means (K := ℝ) m r sliders := promise_broken k m r sliders q h
/-- The triangles that pass stand for their formula, both as sets of real points. -/
theorem match_real (mesh : Mesh) (m : Model) (sliders : Box) (e : Int) (g : Guide) (t : Cells) (walk : List Pass)
    (h : mesh.matches m sliders e g t walk = true) (s : Nat → ℝ) (hs : sliders.holds s) :
    Represents (mesh.solid : V ℝ → Prop) (m.shape s) (e : ℝ) := match_sound mesh m sliders e g t walk h s hs
/-- Two parts that pass keep their gap between all their real points. -/
theorem gap_real (A B : Mesh) (d : Int) (c : Pairs) (over under : List Walk) (g : gapAt A B d c over under = true) :
    Apart (d : ℝ) (A.solid : V ℝ → Prop) B.solid := gap_sound A B d c over under g

end Geo
#print axioms Geo.from_zero
#print axioms Geo.power_deriv
#print axioms Geo.sines_deriv
#print axioms Geo.cosines_deriv
#print axioms Geo.sines_zero
#print axioms Geo.cosines_zero
#print axioms Geo.series
#print axioms Geo.start_sine
#print axioms Geo.start_exp
#print axioms Geo.degree_pos
#print axioms Geo.quarter
#print axioms Geo.opposite
#print axioms Geo.cos_real
#print axioms Geo.turned_back
#print axioms Geo.sine_low
#print axioms Geo.sine_high
#print axioms Geo.exp_low_real
#print axioms Geo.exp_high_real
#print axioms Geo.long_real
#print axioms Geo.angle_sine
#print axioms Geo.angle_cosine
#print axioms Geo.half_turn
#print axioms Geo.kept_real
#print axioms Geo.broken_real
#print axioms Geo.match_real
#print axioms Geo.gap_real
