import Mathlib.Analysis.Matrix.Order
import Mathlib.Analysis.SpecialFunctions.Trigonometric.DerivHyp
import Mathlib.Analysis.SpecialFunctions.Trigonometric.Deriv
import Shapes
import RealEnergy
/-!
What the laws need of the real numbers: roots, curves that no ordered field has, and a table of stiffnesses taken apart.
-/
set_option linter.unusedSectionVars false
namespace Phys
open Set MeasureTheory

/-- What is along `z` and of the size `most`. -/
theorem along_size (k : ℕ) {most : ℝ} {z : ℕ → ℝ} (big : 0 < dot k z z) :
    dot k (fun j => most / √(dot k z z) * z j) (fun j => most / √(dot k z z) * z j) = most * most ∧
      dot k (fun j => most / √(dot k z z) * z j) z = most * √(dot k z z) := by
  have sp : 0 < √(dot k z z) := Real.sqrt_pos.2 big
  have ss : √(dot k z z) * √(dot k z z) = dot k z z := Real.mul_self_sqrt big.le
  have one : dot k (fun j => most / √(dot k z z) * z j) z = most / √(dot k z z) * dot k z z := by
    simp only [dot]; rw [← sum_times]; exact sum_same fun j _ => by ring
  have two : dot k (fun j => most / √(dot k z z) * z j) (fun j => most / √(dot k z z) * z j)
      = most / √(dot k z z) * (most / √(dot k z z)) * dot k z z := by
    simp only [dot]; rw [← sum_times]; exact sum_same fun j _ => by ring
  rw [one, two]
  generalize √(dot k z z) = s at sp ss
  rw [← ss]
  constructor <;> field_simp

/-- **There is always an effort nearest to one that is asked,** within any most above nought. So a hand can hold with a
most in three directions at once, and `heldWithin_sound` is about something. -/
theorem nearest_exists (k : ℕ) {most : ℝ} (hm : 0 < most) (z : ℕ → ℝ) : ∃ y, Nearest k most z y := by
  by_cases small : dot k z z ≤ most * most
  · exact ⟨z, small, 0, le_rfl, fun j _ => by ring, by ring⟩
  · have big : 0 < dot k z z := lt_trans (mul_pos hm hm) (not_le.1 small)
    have size := (along_size k (most := most) big).1
    have ms : most ≤ √(dot k z z) := Real.le_sqrt_of_sq_le (by nlinarith)
    have sp : 0 < √(dot k z z) := Real.sqrt_pos.2 big
    refine ⟨fun j => most / √(dot k z z) * z j, size.le, √(dot k z z) / most - 1, ?_, fun j _ => ?_, ?_⟩
    · rw [sub_nonneg, le_div_iff₀ hm]; linarith
    · field_simp
    · rw [size]; ring

/-- **What rubs always has an answer,** in any number of components: along the motion, along the motion that is about to
begin, or nothing where neither is. With `law_total` no law is ever stuck. -/
theorem rubs_answers (k : ℕ) {most : ℝ} (hm : 0 ≤ most) (h r a : ℕ → ℝ) : ∃ e, (Law.rubs most).admits k h r a e := by
  have nought : ∀ x : ℕ → ℝ, dot k x x = 0 → ∀ j, j < k → x j = 0 := fun x z j hj =>
    mul_self_eq_zero.1 (sum_each_zero (f := fun j => x j * x j) (fun j _ => mul_self_nonneg (x j)) z j hj)
  rcases (dot_self_nonneg k r).eq_or_lt with still | moves
  · have r0 := nought r still.symm
    have er : ∀ e, dot k e r = 0 := fun e => sum_zero fun j hj => by rw [r0 j hj, mul_zero]
    rcases (dot_self_nonneg k a).eq_or_lt with rest | begins
    · have a0 := nought a rest.symm
      have zero : ∀ x, dot k (fun _ => (0 : ℝ)) x = 0 := fun x => sum_zero fun j _ => zero_mul _
      refine ⟨fun _ => 0, ?_, ?_, ?_, fun _ => ⟨?_, ?_⟩⟩
      · rw [zero]; positivity
      · rw [zero]
      · rw [zero, ← still]; ring
      · rw [zero]
      · rw [zero, ← rest]; ring
    · obtain ⟨size, with_a⟩ := along_size k (most := most) begins
      have ss := Real.mul_self_sqrt begins.le
      refine ⟨_, size.le, ?_, ?_, fun _ => ⟨?_, ?_⟩⟩
      · rw [er]
      · rw [er, ← still]; ring
      · rw [with_a]; positivity
      · rw [with_a]; linear_combination most * most * ss
  · obtain ⟨size, with_r⟩ := along_size k (most := most) moves
    have ss := Real.mul_self_sqrt moves.le
    refine ⟨_, size.le, ?_, ?_, fun z => ?_⟩
    · rw [with_r]; positivity
    · rw [with_r]; linear_combination most * most * ss
    · exact absurd (sum_zero fun j hj => by rw [z j hj, mul_zero]) moves.ne'

/-- **Every curve that never falls is the slope of an energy,** which is what it adds up to. So a law may use any such
curve by its name, and what it keeps follows. -/
theorem rising_is_slope {f : ℝ → ℝ} (up : Monotone f) (x y : ℝ) :
    (∫ s in (0:ℝ)..x, f s) + f x * (y - x) ≤ ∫ s in (0:ℝ)..y, f s := by
  have int : ∀ a b : ℝ, IntervalIntegrable f volume a b := fun a b => up.intervalIntegrable
  have split : (∫ s in (0:ℝ)..y, f s) - ∫ s in (0:ℝ)..x, f s = ∫ s in x..y, f s :=
    intervalIntegral.integral_interval_sub_left (int 0 y) (int 0 x)
  suffices f x * (y - x) ≤ ∫ s in x..y, f s by linarith
  rcases le_total x y with l | l
  · have := intervalIntegral.integral_mono_on l (intervalIntegrable_const (c := f x)) (int x y) fun s hs => up hs.1
    rw [intervalIntegral.integral_const, smul_eq_mul] at this; linarith
  · have := intervalIntegral.integral_mono_on l (int y x) (intervalIntegrable_const (c := f x)) fun s hs => up hs.2
    rw [intervalIntegral.integral_const, smul_eq_mul] at this
    rw [intervalIntegral.integral_symm]; linarith

theorem named_curve_sound {f resist : ℝ → ℝ} (up : Monotone f) (against : ∀ r, 0 ≤ resist r * r) :
    (One.mk (fun x => ∫ s in (0:ℝ)..x, f s) f (fun x r => f x + resist r)).Sound :=
  ⟨fun x y => rising_is_slope up x y, fun h r => by have := against r; simp only; linarith⟩

/-- A curve that never falls and goes through nought never helps the motion. -/
theorem rising_against {f : ℝ → ℝ} (up : Monotone f) (still : f 0 = 0) (r : ℝ) : 0 ≤ f r * r := by
  rcases le_total 0 r with l | l
  · exact _root_.mul_nonneg (still ▸ up l) l
  · exact mul_nonneg_of_nonpos_of_nonpos (still ▸ up l) l

/-- **What lets current through one way,** by the curve of the exponential, only resists. -/
theorem one_way_sound {leak softness : ℝ} (hl : 0 ≤ leak) (hs : 0 < softness) :
    (One.resists fun r : ℝ => leak * (Real.exp (r / softness) - 1)).Sound := by
  refine resists_sound (rising_against (fun x y l => ?_) (by simp))
  have := Real.exp_le_exp.2 (div_le_div_of_nonneg_right l hs.le)
  exact mul_le_mul_of_nonneg_left (by linarith) hl

theorem tanh_rises : Monotone Real.tanh := by
  intro x y l
  rw [Real.tanh_eq_sinh_div_cosh, Real.tanh_eq_sinh_div_cosh, div_le_div_iff₀ (Real.cosh_pos x) (Real.cosh_pos y)]
  have := Real.sinh_nonneg_iff.2 (sub_nonneg.2 l)
  rw [Real.sinh_sub] at this
  linarith

/-- A curve that levels off on both sides, the hyperbolic tangent, only resists. -/
theorem levelling_sound {most softness : ℝ} (hm : 0 ≤ most) (hs : 0 < softness) :
    (One.resists fun r : ℝ => most * Real.tanh (r / softness)).Sound := by
  refine resists_sound (rising_against (fun x y l => ?_) (by simp))
  exact mul_le_mul_of_nonneg_left (tanh_rises (div_le_div_of_nonneg_right l hs.le)) hm

/-- The fourth power, continued below nought so that it never falls, as a place that radiates needs it. -/
theorem fourth_rises : Monotone fun x : ℝ => x * |x| ^ 3 := by
  intro x y l
  simp only
  rcases le_total 0 x with hx | hx
  · rw [abs_of_nonneg hx, abs_of_nonneg (hx.trans l)]
    have := hx.trans l
    gcongr
  · rcases le_total 0 y with hy | hy
    · exact (mul_nonpos_of_nonpos_of_nonneg hx (by positivity)).trans (by positivity)
    · rw [abs_of_nonpos hx, abs_of_nonpos hy]
      have : (-y) ^ 4 ≤ (-x) ^ 4 := by gcongr; linarith
      nlinarith

/-- **A path round a region holds as a rope round a post does.** The efforts `one` and `two` of its two runs differ by no
more than their sum times the hyperbolic tangent of half the grip times the angle, exactly when neither is more than the
other times the exponential of the grip times the angle. -/
theorem round_a_post (one two turned : ℝ) :
    |one - two| ≤ (one + two) * Real.tanh (turned / 2) ↔
      one ≤ two * Real.exp turned ∧ two ≤ one * Real.exp turned := by
  set u := Real.exp (turned / 2) with hu
  have up : 0 < u := Real.exp_pos _
  have e : Real.exp turned = u * u := by rw [hu, ← Real.exp_add]; congr 1; ring
  have t : Real.tanh (turned / 2) = (u * u - 1) / (u * u + 1) := by
    rw [Real.tanh_eq_sinh_div_cosh, Real.sinh_eq, Real.cosh_eq, Real.exp_neg, ← hu]
    field_simp
  have den : 0 < u * u + 1 := by positivity
  have d : (one + two) * ((u * u - 1) / (u * u + 1)) * (u * u + 1) = (one + two) * (u * u - 1) := by field_simp
  rw [e, t, abs_le]
  generalize (one + two) * ((u * u - 1) / (u * u + 1)) = q at d
  constructor
  · rintro ⟨a, b⟩
    have a' := mul_le_mul_of_nonneg_right a den.le
    have b' := mul_le_mul_of_nonneg_right b den.le
    constructor <;> nlinarith
  · rintro ⟨a, b⟩
    constructor
    · refine le_of_mul_le_mul_right ?_ den; nlinarith
    · refine le_of_mul_le_mul_right ?_ den; nlinarith

/-- A sine wave as a course: its value is the rate of what it has added up to, and its slope is the rate of its value. -/
theorem sine_course (middle height hertz t : ℝ) (hz : hertz ≠ 0) :
    HasDerivAt (fun t => middle * t + height / (2 * Real.pi * hertz) * (1 - Real.cos (2 * Real.pi * hertz * t)))
        (middle + height * Real.sin (2 * Real.pi * hertz * t)) t ∧
      HasDerivAt (fun t => middle + height * Real.sin (2 * Real.pi * hertz * t))
        (height * (2 * Real.pi * hertz) * Real.cos (2 * Real.pi * hertz * t)) t := by
  have inner : HasDerivAt (fun t : ℝ => 2 * Real.pi * hertz * t) (2 * Real.pi * hertz) t := by
    simpa using (hasDerivAt_id t).const_mul (2 * Real.pi * hertz)
  have pi := Real.pi_ne_zero
  constructor
  · have := ((hasDerivAt_id t).const_mul middle).add ((inner.cos.const_sub 1).const_mul (height / (2 * Real.pi * hertz)))
    refine this.congr_deriv ?_
    field_simp
  · exact ((inner.sin.const_mul height).const_add middle).congr_deriv (by ring)

/-- **What shakes a part for ever.** It speeds up by a sine with the peak `peak`, `hertz` times a second. Its speed and its place
are what that adds up to, so that it goes to and fro about one place. -/
theorem shaken_course (peak hertz t : ℝ) (hz : hertz ≠ 0) :
    HasDerivAt (fun t => -(peak / (2 * Real.pi * hertz) ^ 2) * Real.sin (2 * Real.pi * hertz * t))
        (-(peak / (2 * Real.pi * hertz)) * Real.cos (2 * Real.pi * hertz * t)) t ∧
      HasDerivAt (fun t => -(peak / (2 * Real.pi * hertz)) * Real.cos (2 * Real.pi * hertz * t))
        (peak * Real.sin (2 * Real.pi * hertz * t)) t := by
  have inner : HasDerivAt (fun t : ℝ => 2 * Real.pi * hertz * t) (2 * Real.pi * hertz) t := by
    simpa using (hasDerivAt_id t).const_mul (2 * Real.pi * hertz)
  have pi := Real.pi_ne_zero
  constructor
  · exact (inner.sin.const_mul _).congr_deriv (by field_simp)
  · exact (inner.cos.const_mul _).congr_deriv (by field_simp)

/-- **A knock.** For `long` seconds what holds the part speeds up by half a sine with the peak `peak`. It starts at rest, and at the
end nothing speeds it up any more and it goes at `2 * peak * long / π`. -/
theorem knock_course (peak long : ℝ) (hl : long ≠ 0) :
    let place := fun t => peak * long / Real.pi * (t - long / Real.pi * Real.sin (Real.pi / long * t))
    let speed := fun t => peak * long / Real.pi * (1 - Real.cos (Real.pi / long * t))
    let more := fun t => peak * Real.sin (Real.pi / long * t)
    (∀ t, HasDerivAt place (speed t) t ∧ HasDerivAt speed (more t) t) ∧
      place 0 = 0 ∧ speed 0 = 0 ∧ more 0 = 0 ∧ more long = 0 ∧ speed long = 2 * peak * long / Real.pi := by
  have pi := Real.pi_ne_zero
  have whole : Real.pi / long * long = Real.pi := by field_simp
  refine ⟨fun t => ?_, by simp, by simp, by simp, by simp [whole], ?_⟩
  · have inner : HasDerivAt (fun t : ℝ => Real.pi / long * t) (Real.pi / long) t := by
      simpa using (hasDerivAt_id t).const_mul (Real.pi / long)
    constructor
    · exact (((hasDerivAt_id t).sub (inner.sin.const_mul (long / Real.pi))).const_mul _).congr_deriv (by field_simp)
    · exact ((inner.cos.const_sub 1).const_mul _).congr_deriv (by field_simp)
  · simp only [whole, Real.cos_pi]; ring

/-- **A fall that is stopped.** What lands at `speed` is at rest `long` seconds later, when half a sine slows it down whose
peak is `π * speed / (2 * long)`. That is the peak that `stops_with` in `core/src/study/rules.rs` gives. -/
theorem stopped_course (speed long : ℝ) (hl : long ≠ 0) :
    let place := fun t => speed / 2 * (t + long / Real.pi * Real.sin (Real.pi / long * t))
    let goes := fun t => speed / 2 * (1 + Real.cos (Real.pi / long * t))
    let more := fun t => -(Real.pi * speed / (2 * long)) * Real.sin (Real.pi / long * t)
    (∀ t, HasDerivAt place (goes t) t ∧ HasDerivAt goes (more t) t) ∧
      place 0 = 0 ∧ goes 0 = speed ∧ more 0 = 0 ∧ more long = 0 ∧ goes long = 0 := by
  have pi := Real.pi_ne_zero
  have whole : Real.pi / long * long = Real.pi := by field_simp
  refine ⟨fun t => ?_, by simp, by simp; ring, by simp, by simp [whole], by simp [whole]⟩
  have inner : HasDerivAt (fun t : ℝ => Real.pi / long * t) (Real.pi / long) t := by
    simpa using (hasDerivAt_id t).const_mul (Real.pi / long)
  constructor
  · exact (((hasDerivAt_id t).add (inner.sin.const_mul (long / Real.pi))).const_mul _).congr_deriv (by field_simp)
  · exact ((inner.cos.const_add 1).const_mul _).congr_deriv (by field_simp)

open scoped MatrixOrder in
/-- **Every table of stiffnesses that takes work is a sum of mixes.** Whatever the material, there are as many mixes of
its ways as it has ways, each a spring by itself, that answer together as the table does. -/
theorem table_is_mixes {n : ℕ} {C : Matrix (Fin n) (Fin n) ℝ} (h : C.PosSemidef) :
    ∃ share : Fin n → Fin n → ℝ, ∀ x i, C.mulVec x i = ∑ l, share l i * ∑ j, share l j * x j := by
  have nonneg : 0 ≤ C := Matrix.nonneg_iff_posSemidef.2 h
  have root : CFC.sqrt C * CFC.sqrt C = C := CFC.sqrt_mul_sqrt_self C nonneg
  have turned : (CFC.sqrt C).IsHermitian := (Matrix.nonneg_iff_posSemidef.1 (CFC.sqrt_nonneg C)).isHermitian
  generalize CFC.sqrt C = B at root turned
  subst root
  refine ⟨fun l j => B l j, fun x i => ?_⟩
  rw [← Matrix.mulVec_mulVec]
  have same : ∀ l, B i l = B l i := fun l => by simpa using turned.apply l i
  change ∑ l, B i l * ∑ j, B l j * x j = _
  simp only [same]

/-- **There is a stretch.** What carries one on a spring of one swings by the cosine, and keeps a half for ever. So the
theorems about time are about something. -/
theorem a_stretch : ∃ (parts : List (Part ℝ ℕ)) (o : ℝ → Outside ℝ) (μ : ℝ → Moment ℝ ℕ),
    parts.length = 2 ∧ Stretch 1 parts o μ (fun _ _ => 0) 0 1 ∅ ∧ ∀ t, kept 1 parts o μ t = 1 / 2 := by
  let see : ℝ → ℕ → Seen ℝ := fun t _ => ⟨Real.cos t, fun _ => 1, 0⟩
  let μ : ℝ → Moment ℝ ℕ := fun t => ⟨see t, fun _ => -Real.sin t, fun _ => -Real.cos t,
    fun id _ => if id = 0 then -Real.cos t else Real.cos t, fun _ => false⟩
  let parts : List (Part ℝ ℕ) := [{ id := 0, measure := fun _ => .prim 0, shape := .carries 1 },
    { id := 1, measure := fun _ => .prim 0,
      shape := .responds (.steady 1) (fun x => x 0 * x 0 / 2) (fun x _ => x 0) (fun x _ _ => x 0) }]
  refine ⟨parts, fun t => ⟨t, fun _ => 0⟩, μ, rfl, ⟨zero_le_one, countable_empty, ?_, ?_, fun _ _ => rfl, ?_, ?_, ?_, ?_, ?_⟩, ?_⟩
  · intro p m
    simp only [parts, List.mem_cons, List.not_mem_nil, or_false] at m
    rcases m with rfl | rfl
    · trivial
    · refine ⟨fun x y => ?_, fun j _ => continuous_apply 0⟩
      simp only [sum]; nlinarith [sq_nonneg (y 0 - x 0)]
  · intro t _
    refine ⟨fun el m => ?_, fun i _ => ?_⟩
    · simp only [parts, List.map_cons, List.map_nil, List.mem_cons, List.not_mem_nil, or_false] at m
      rcases m with rfl | rfl <;>
        simp [Element.Kept, Element.off, Element.Bears, Part.now, Shape.now, Law.scaled, Signal.now, Law.admits, Element.e,
          Element.a, Element.h, Measure.gain, Measure.row, Measure.drift, Measure.val, sum, μ, see]
    · simp [push, total, Element.push, parts, Part.now, Element.e, Measure.row, sum, μ, see]
  · intro t _
    refine ⟨fun g => ?_, fun g => ?_⟩
    · simpa [μ, see, sum] using Real.hasDerivAt_cos t
    · refine ((Real.hasDerivAt_sin t).neg.congr_of_eventuallyEq (Filter.Eventually.of_forall fun s => ?_)).congr_deriv ?_ <;>
        simp [μ, see, sum]
  · intro g; exact Real.continuous_cos.continuousOn
  · intro g; simp only [μ, see, sum]; fun_prop
  · intro p m
    simp only [parts, List.mem_cons, List.not_mem_nil, or_false] at m
    rcases m with rfl | rfl <;> exact continuousOn_const
  · intro p m t _
    simp only [parts, List.mem_cons, List.not_mem_nil, or_false] at m
    rcases m with rfl | rfl <;> exact hasDerivAt_const t (1 : ℝ)
  · intro t
    simp [kept, energy, total, parts, Element.holds, Element.off, Part.now, Shape.now, Law.scaled, Law.held, Signal.now, dot, sum,
      Element.r, Element.h, Measure.rate, Measure.row, Measure.val, μ, see]
    nlinarith [Real.sin_sq_add_cos_sq t]

#print axioms Phys.along_size
#print axioms Phys.nearest_exists
#print axioms Phys.rubs_answers
#print axioms Phys.rising_is_slope
#print axioms Phys.named_curve_sound
#print axioms Phys.rising_against
#print axioms Phys.one_way_sound
#print axioms Phys.tanh_rises
#print axioms Phys.levelling_sound
#print axioms Phys.fourth_rises
#print axioms Phys.round_a_post
#print axioms Phys.sine_course
#print axioms Phys.shaken_course
#print axioms Phys.knock_course
#print axioms Phys.stopped_course
#print axioms Phys.table_is_mixes
#print axioms Phys.a_stretch
end Phys
