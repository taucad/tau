import Mathlib.MeasureTheory.Integral.DivergenceTheorem
import Mathlib.MeasureTheory.Integral.IntervalIntegral.FundThmCalculus
import Mathlib.Analysis.Calculus.Deriv.Mul
import Events
/-!
Energy over time. The base says what a model's accounts are at one moment. Here a model runs for a stretch of time in
the real numbers, and what it keeps at the end less what it kept at the start is what came in less what was lost.

A stretch is the time between two events (Events.lean), so the parts that are there and the groups that have let go do
not change in it. Speeds do not jump in it, but second rates and efforts may, at as many moments as can be counted: a
thing that sticks and slips does so.
-/
set_option linter.unusedSectionVars false
namespace Phys
open Set MeasureTheory Filter Topology Asymptotics

noncomputable instance : Number ℝ where
  toField := inferInstance
  linear := inferInstance
  lawful := inferInstance
  ordered := inferInstance

variable {G : Type}

theorem sum_deriv {n : ℕ} {f : ℝ → ℕ → ℝ} {f' : ℕ → ℝ} {t : ℝ} (h : ∀ i, i < n → HasDerivAt (fun s => f s i) (f' i) t) :
    HasDerivAt (fun s => sum n (f s)) (sum n f') t := by
  induction n with
  | zero => exact hasDerivAt_const t (0 : ℝ)
  | succ n ih => exact (ih fun i hi => h i (by omega)).add (h n (by omega))

theorem sum_cont {n : ℕ} {f : ℝ → ℕ → ℝ} {S : Set ℝ} (h : ∀ i, i < n → ContinuousOn (fun s => f s i) S) :
    ContinuousOn (fun s => sum n (f s)) S := by
  induction n with
  | zero => exact continuousOn_const
  | succ n ih => exact (ih fun i hi => h i (by omega)).add (h n (by omega))

theorem total_deriv {E : Type} {l : List E} {f : ℝ → E → ℝ} {f' : E → ℝ} {t : ℝ}
    (h : ∀ e ∈ l, HasDerivAt (fun s => f s e) (f' e) t) : HasDerivAt (fun s => total l (f s)) (total l f') t := by
  induction l with
  | nil => exact hasDerivAt_const t (0 : ℝ)
  | cons a l ih => exact (h a List.mem_cons_self).add (ih fun e m => h e (List.mem_cons_of_mem a m))

theorem total_cont {E : Type} {l : List E} {f : ℝ → E → ℝ} {S : Set ℝ} (h : ∀ e ∈ l, ContinuousOn (fun s => f s e) S) :
    ContinuousOn (fun s => total l (f s)) S := by
  induction l with
  | nil => exact continuousOn_const
  | cons a l ih => exact (h a List.mem_cons_self).add (ih fun e m => h e (List.mem_cons_of_mem a m))

theorem total_map {E F : Type} (l : List E) (g : E → F) (f : F → ℝ) : total (l.map g) f = total l (fun e => f (g e)) := by
  induction l with
  | nil => rfl
  | cons a l ih => simp only [List.map_cons, total, ih]

/-- **An energy that lies above its slopes changes by its slope,** along any course on which the slope does not jump. So
the account `keeps` of a law that responds is the rate of the energy it holds. Nothing is asked of the energy itself. -/
theorem held_deriv {k : ℕ} {held : (ℕ → ℝ) → ℝ} {still : (ℕ → ℝ) → ℕ → ℝ}
    (bowed : ∀ x y, held x + sum k (fun j => still x j * (y j - x j)) ≤ held y) {h : ℝ → ℕ → ℝ} {r : ℕ → ℝ} {t : ℝ}
    (dh : ∀ j, j < k → HasDerivAt (fun s => h s j) (r j) t) (even : ∀ j, j < k → ContinuousAt (fun s => still (h s) j) t) :
    HasDerivAt (fun s => held (h s)) (dot k (still (h t)) r) t := by
  have line : HasDerivAt (fun s => sum k (fun j => still (h t) j * (h s j - h t j))) (dot k (still (h t)) r) t :=
    sum_deriv fun j hj => by simpa using ((dh j hj).sub_const (h t j)).const_mul (still (h t) j)
  have small : ∀ m, m ≤ k → (fun s => sum m (fun j => (still (h s) j - still (h t) j) * (h s j - h t j))) =o[𝓝 t] fun s => s - t := by
    intro m hm
    induction m with
    | zero => exact isLittleO_zero _ _
    | succ m ih =>
      refine (ih (by omega)).add ?_
      have a : (fun s => still (h s) m - still (h t) m) =o[𝓝 t] fun _ => (1 : ℝ) := by
        rw [isLittleO_one_iff]
        have := (even m (by omega)).tendsto.sub_const (still (h t) m)
        simpa using this
      have b : (fun s => h s m - h t m) =O[𝓝 t] fun s => s - t := (dh m (by omega)).isBigO_sub
      simpa using a.mul_isBigO b
  have gap : (fun s => held (h s) - held (h t) - sum k (fun j => still (h t) j * (h s j - h t j))) =o[𝓝 t] fun s => s - t := by
    refine IsBigO.trans_isLittleO (IsBigO.of_bound 1 (Eventually.of_forall fun s => ?_)) (small k le_rfl)
    have one := bowed (h t) (h s)
    have two := bowed (h s) (h t)
    have e : sum k (fun j => (still (h s) j - still (h t) j) * (h s j - h t j))
        = (-1) * sum k (fun j => still (h s) j * (h t j - h s j)) + (-1) * sum k (fun j => still (h t) j * (h s j - h t j)) := by
      rw [← sum_times, ← sum_times, ← sum_add]
      exact sum_same fun j _ => by ring
    rw [one_mul, Real.norm_eq_abs, Real.norm_eq_abs, abs_of_nonneg (by linarith), e]
    exact le_trans (by linarith) (le_abs_self _)
  have flat : HasDerivAt (fun s => held (h s) - held (h t) - sum k (fun j => still (h t) j * (h s j - h t j))) 0 t := by
    rw [hasDerivAt_iff_isLittleO]
    simp only [sub_self, mul_zero, sum_none, sub_zero, smul_zero]
    exact gap
  have all := (flat.add line).add_const (held (h t))
  rw [zero_add] at all
  refine all.congr_of_eventuallyEq (Eventually.of_forall fun s => ?_)
  simp only [Pi.add_apply]; ring

/-- Geometry and the coordinates belong together at a moment: what each primitive sees changes at the rate that its row
and the speeds give, and that rate changes as the second rates and the drift say. -/
structure Runs (n : ℕ) (μ : ℝ → Moment ℝ G) (t : ℝ) : Prop where
  value : ∀ g, HasDerivAt (fun s => ((μ s).see g).val) (sum n fun i => ((μ t).see g).row i * (μ t).v i) t
  speed : ∀ g, HasDerivAt (fun s => sum n fun i => ((μ s).see g).row i * (μ s).v i)
    ((sum n fun i => ((μ t).see g).row i * (μ t).acc i) + ((μ t).see g).drift) t

theorem val_runs {n : ℕ} {μ : ℝ → Moment ℝ G} {t : ℝ} (c : Runs n μ t) (m : Measure ℝ G) :
    HasDerivAt (fun s => m.val (μ s).see) (m.rate n (μ t).see (μ t).v) t := by
  induction m with
  | prim g => exact c.value g
  | times x m ih => rw [rate_times]; exact ih.const_mul x
  | plus a b iha ihb => rw [rate_plus]; exact iha.add ihb

theorem gain_times (n : ℕ) (see : G → Seen ℝ) (acc : ℕ → ℝ) (c : ℝ) (m : Measure ℝ G) :
    (Measure.times c m).gain n see acc = c * m.gain n see acc := by
  have := rate_times n see acc c m
  simp only [Measure.rate] at this
  simp only [Measure.gain, Measure.drift, this]; ring

theorem gain_plus (n : ℕ) (see : G → Seen ℝ) (acc : ℕ → ℝ) (a b : Measure ℝ G) :
    (Measure.plus a b).gain n see acc = a.gain n see acc + b.gain n see acc := by
  have := rate_plus n see acc a b
  simp only [Measure.rate] at this
  simp only [Measure.gain, Measure.drift, this]; ring

theorem rate_runs {n : ℕ} {μ : ℝ → Moment ℝ G} {t : ℝ} (c : Runs n μ t) (m : Measure ℝ G) :
    HasDerivAt (fun s => m.rate n (μ s).see (μ s).v) (m.gain n (μ t).see (μ t).acc) t := by
  induction m with
  | prim g => exact c.speed g
  | times x m ih => simp only [rate_times, gain_times]; exact ih.const_mul x
  | plus a b iha ihb => simp only [rate_plus, gain_plus]; exact iha.add ihb

theorem val_cont {μ : ℝ → Moment ℝ G} {S : Set ℝ} (c : ∀ g, ContinuousOn (fun s => ((μ s).see g).val) S)
    (m : Measure ℝ G) : ContinuousOn (fun s => m.val (μ s).see) S := by
  induction m with
  | prim g => exact c g
  | times x m ih => exact continuousOn_const.mul ih
  | plus a b iha ihb => exact iha.add ihb

theorem rate_cont {n : ℕ} {μ : ℝ → Moment ℝ G} {S : Set ℝ}
    (c : ∀ g, ContinuousOn (fun s => sum n fun i => ((μ s).see g).row i * (μ s).v i) S) (m : Measure ℝ G) :
    ContinuousOn (fun s => m.rate n (μ s).see (μ s).v) S := by
  induction m with
  | prim g => exact c g
  | times x m ih => simp only [rate_times]; exact continuousOn_const.mul ih
  | plus a b iha ihb => simp only [rate_plus]; exact iha.add ihb

/-- How strong a part is: the signal that a responding law is multiplied by, and one for every other law. -/
noncomputable def Part.factor (n : ℕ) (μ : Moment ℝ G) (o : Outside ℝ) (p : Part ℝ G) : ℝ :=
  match p.shape with
  | .responds by_ _ _ _ => by_.now n μ o
  | _ => 1

/-- **What a part stirs in when its strength changes:** the rate of its strength times the energy it would keep at the
strength one. A spring made stiffer while it is stretched has work done on it, and this is that power from outside. -/
noncomputable def Part.stirs (rate : ℝ) (n : ℕ) (μ : Moment ℝ G) (o : Outside ℝ) (p : Part ℝ G) : ℝ :=
  if (p.now n μ o).off μ = true then 0 else
    match p.shape with
    | .responds _ held _ _ => rate * held ((p.now n μ o).h μ)
    | _ => 0

/-- A part whose law at the strength one lies above its slopes and has a slope that does not jump. It says nothing of a
law that does not respond. -/
def Part.Even (p : Part ℝ G) : Prop :=
  match p.shape with
  | .responds _ held still _ =>
      (∀ x y, held x + sum p.k (fun j => still x j * (y j - x j)) ≤ held y) ∧ ∀ j, j < p.k → Continuous fun x => still x j
  | _ => True

/-- **The accounts of a part are the rate of the energy it holds.** -/
theorem part_deriv {n : ℕ} {μ : ℝ → Moment ℝ G} {o : ℝ → Outside ℝ} {p : Part ℝ G} {t w : ℝ} (c : Runs n μ t)
    (even : p.Even) (gone : ∀ᶠ s in 𝓝 t, (μ s).gone = (μ t).gone)
    (factor : HasDerivAt (fun s => p.factor n (μ s) (o s)) w t) :
    HasDerivAt (fun s => (p.now n (μ s) (o s)).holds n (μ s))
      ((p.now n (μ t) (o t)).keeps n (μ t) + p.stirs w n (μ t) (o t)) t := by
  have same : ∀ᶠ s in 𝓝 t, (p.now n (μ s) (o s)).off (μ s) = (p.now n (μ t) (o t)).off (μ t) := by
    filter_upwards [gone] with s hs
    simp only [Element.off, Part.now, hs]
  by_cases g : (p.now n (μ t) (o t)).off (μ t) = true
  · have : (p.now n (μ t) (o t)).keeps n (μ t) + p.stirs w n (μ t) (o t) = 0 := by
      simp only [Element.keeps, Part.stirs, g, ite_true, add_zero]
    rw [this]
    refine (hasDerivAt_const t (0 : ℝ)).congr_of_eventuallyEq ?_
    filter_upwards [same] with s hs
    simp only [Element.holds, hs, g, ite_true]
  · have here : (fun s => (p.now n (μ s) (o s)).holds n (μ s)) =ᶠ[𝓝 t]
        fun s => (p.shape.now n (μ s) (o s)).held p.k ((p.now n (μ s) (o s)).h (μ s)) ((p.now n (μ s) (o s)).r n (μ s)) := by
      filter_upwards [same] with s hs
      simp only [Element.holds, hs, g, Bool.false_eq_true, ite_false]
      rfl
    refine HasDerivAt.congr_of_eventuallyEq ?_ here
    simp only [Element.keeps, Part.stirs, g, Bool.false_eq_true, ite_false]
    obtain ⟨id, k, measure, shape, most, group, back, begins⟩ := p
    cases shape with
    | responds by_ held still answer =>
      simp only [Part.Even] at even
      simp only [Part.factor] at factor
      have dh : ∀ j, j < k → HasDerivAt (fun s => (measure j).val (μ s).see) ((measure j).rate n (μ t).see (μ t).v) t :=
        fun j _ => val_runs c (measure j)
      have cont : ContinuousAt (fun s => fun j => (measure j).val (μ s).see) t :=
        continuousAt_pi.2 fun j => (val_runs c (measure j)).continuousAt
      have d := held_deriv even.1 dh (fun j hj => ((even.2 j hj).continuousAt).comp cont)
      have both := factor.mul d
      change HasDerivAt (fun s => by_.now n (μ s) (o s) * held (fun j => (measure j).val (μ s).see))
        (dot k (fun j => by_.now n (μ t) (o t) * still (fun j => (measure j).val (μ t).see) j) (fun j => (measure j).rate n (μ t).see (μ t).v) + w * held (fun j => (measure j).val (μ t).see)) t
      have e : dot k (fun j => by_.now n (μ t) (o t) * still (fun j => (measure j).val (μ t).see) j)
          (fun j => (measure j).rate n (μ t).see (μ t).v)
          = by_.now n (μ t) (o t) * dot k (still fun j => (measure j).val (μ t).see) (fun j => (measure j).rate n (μ t).see (μ t).v) := by
        unfold dot
        rw [← sum_times]
        exact sum_same fun j _ => by ring
      rw [e, add_comm]
      exact both
    | carries m =>
      rw [add_zero]
      change HasDerivAt (fun s => m * dot k (fun j => (measure j).rate n (μ s).see (μ s).v) (fun j => (measure j).rate n (μ s).see (μ s).v) / 2)
        (m * dot k (fun j => (measure j).gain n (μ t).see (μ t).acc) (fun j => (measure j).rate n (μ t).see (μ t).v)) t
      have d : HasDerivAt (fun s => dot k (fun j => (measure j).rate n (μ s).see (μ s).v) (fun j => (measure j).rate n (μ s).see (μ s).v))
          (sum k fun j => (measure j).gain n (μ t).see (μ t).acc * (measure j).rate n (μ t).see (μ t).v
            + (measure j).rate n (μ t).see (μ t).v * (measure j).gain n (μ t).see (μ t).acc) t :=
        sum_deriv fun j _ => (rate_runs c (measure j)).mul (rate_runs c (measure j))
      have e : m * dot k (fun j => (measure j).gain n (μ t).see (μ t).acc) (fun j => (measure j).rate n (μ t).see (μ t).v)
          = m * (sum k fun j => (measure j).gain n (μ t).see (μ t).acc * (measure j).rate n (μ t).see (μ t).v
            + (measure j).rate n (μ t).see (μ t).v * (measure j).gain n (μ t).see (μ t).acc) / 2 := by
        have : (sum k fun j => (measure j).gain n (μ t).see (μ t).acc * (measure j).rate n (μ t).see (μ t).v
            + (measure j).rate n (μ t).see (μ t).v * (measure j).gain n (μ t).see (μ t).acc)
            = 2 * dot k (fun j => (measure j).gain n (μ t).see (μ t).acc) (fun j => (measure j).rate n (μ t).see (μ t).v) := by
          unfold dot
          rw [← sum_times]
          exact sum_same fun j _ => by ring
        rw [this]; ring
      rw [e]
      exact (d.const_mul m).div_const 2
    | rubs most => simpa [Part.now, Shape.now, Law.held, Law.keeps] using hasDerivAt_const t (0 : ℝ)
    | bounds lo hi => simpa [Part.now, Shape.now, Law.held, Law.keeps] using hasDerivAt_const t (0 : ℝ)
    | passes w => simpa [Part.now, Shape.now, Law.held, Law.keeps] using hasDerivAt_const t (0 : ℝ)
    | gives u => simpa [Part.now, Shape.now, Law.held, Law.keeps] using hasDerivAt_const t (0 : ℝ)
    | sets x y z => simpa [Part.now, Shape.now, Law.held, Law.keeps] using hasDerivAt_const t (0 : ℝ)

/-- One stretch of time from `a` to `b` of a model of the parts `parts`, which are all there. `w` is how fast the
strength of each part changes. Off a set of moments that can be counted everything has its rate, and at all of them where
things are and how fast they move does not jump. -/
structure Stretch (n : ℕ) (parts : List (Part ℝ G)) (o : ℝ → Outside ℝ) (μ : ℝ → Moment ℝ G) (w : Part ℝ G → ℝ → ℝ)
    (a b : ℝ) (few : Set ℝ) : Prop where
  order : a ≤ b
  countable : few.Countable
  even : ∀ p ∈ parts, p.Even
  solves : ∀ t ∈ Ioo a b, Solves n (parts.map fun p => p.now n (μ t) (o t)) (μ t)
  gone : ∀ t ∈ Icc a b, (μ t).gone = (μ a).gone
  runs : ∀ t ∈ Ioo a b \ few, Runs n μ t
  places : ∀ g, ContinuousOn (fun s => ((μ s).see g).val) (Icc a b)
  speeds : ∀ g, ContinuousOn (fun s => sum n fun i => ((μ s).see g).row i * (μ s).v i) (Icc a b)
  strength : ∀ p ∈ parts, ContinuousOn (fun s => p.factor n (μ s) (o s)) (Icc a b)
  stirred : ∀ p ∈ parts, ∀ t ∈ Ioo a b \ few, HasDerivAt (fun s => p.factor n (μ s) (o s)) (w p t) t

/-- What the parts keep at the moment `t`. -/
noncomputable def kept (n : ℕ) (parts : List (Part ℝ G)) (o : ℝ → Outside ℝ) (μ : ℝ → Moment ℝ G) (t : ℝ) : ℝ :=
  energy n (parts.map fun p => p.now n (μ t) (o t)) (μ t)

/-- The power that comes in from outside, by what is given and set and by laws that are made stronger, less what is lost. -/
noncomputable def gained (n : ℕ) (parts : List (Part ℝ G)) (o : ℝ → Outside ℝ) (μ : ℝ → Moment ℝ G)
    (w : Part ℝ G → ℝ → ℝ) (t : ℝ) : ℝ :=
  total (parts.map fun p => p.now n (μ t) (o t)) (fun el => el.brings n (μ t))
    + total parts (fun p => p.stirs (w p t) n (μ t) (o t))
    - total (parts.map fun p => p.now n (μ t) (o t)) (fun el => el.loses n (μ t))

theorem part_cont {n : ℕ} {parts : List (Part ℝ G)} {o : ℝ → Outside ℝ} {μ : ℝ → Moment ℝ G} {w : Part ℝ G → ℝ → ℝ}
    {a b : ℝ} {few : Set ℝ} (c : Stretch n parts o μ w a b few) {p : Part ℝ G} (m : p ∈ parts) :
    ContinuousOn (fun s => (p.now n (μ s) (o s)).holds n (μ s)) (Icc a b) := by
  have even := c.even p m
  have strength := c.strength p m
  have off : ∀ s ∈ Icc a b, (p.now n (μ s) (o s)).off (μ s) = (p.now n (μ a) (o a)).off (μ a) := by
    intro s hs
    simp only [Element.off, Part.now, c.gone s hs]
  by_cases g : (p.now n (μ a) (o a)).off (μ a) = true
  · refine (continuousOn_const (c := (0 : ℝ))).congr fun s hs => ?_
    simp only [Element.holds, off s hs, g, ite_true]
  · suffices ContinuousOn (fun s => (p.shape.now n (μ s) (o s)).held p.k ((p.now n (μ s) (o s)).h (μ s))
        ((p.now n (μ s) (o s)).r n (μ s))) (Icc a b) by
      refine this.congr fun s hs => ?_
      simp only [Element.holds, off s hs, g, Bool.false_eq_true, ite_false]
      rfl
    obtain ⟨id, k, measure, shape, most, group, back, begins⟩ := p
    cases shape with
    | responds by_ held still answer =>
      simp only [Part.Even] at even
      simp only [Part.factor] at strength
      have h : ContinuousOn (fun s => fun j => (measure j).val (μ s).see) (Icc a b) :=
        continuousOn_pi.2 fun j => val_cont c.places (measure j)
      change ContinuousOn (fun s => by_.now n (μ s) (o s) * held (fun j => (measure j).val (μ s).see)) (Icc a b)
      refine strength.mul ?_
      -- The energy lies between two slopes, and both go to it.
      intro t ht
      have hj : ∀ j, Tendsto (fun s => (measure j).val (μ s).see) (𝓝[Icc a b] t) (𝓝 ((measure j).val (μ t).see)) :=
        fun j => val_cont c.places (measure j) t ht
      have st : ∀ j, j < k → Tendsto (fun s => still (fun j => (measure j).val (μ s).see) j) (𝓝[Icc a b] t)
          (𝓝 (still (fun j => (measure j).val (μ t).see) j)) :=
        fun j jk => ((even.2 j jk).continuousAt).comp_continuousWithinAt (h t ht)
      have limit : ∀ (f : ℝ → ℕ → ℝ) (l : ℕ → ℝ), (∀ j, j < k → Tendsto (fun s => f s j) (𝓝[Icc a b] t) (𝓝 (l j))) →
          ∀ m, m ≤ k → Tendsto (fun s => sum m (f s)) (𝓝[Icc a b] t) (𝓝 (sum m l)) := by
        intro f l hf m
        induction m with
        | zero => intro _; exact tendsto_const_nhds
        | succ m ih => intro hm; exact (ih (by omega)).add (hf m (by omega))
      have low := limit (fun s j => still (fun j => (measure j).val (μ t).see) j * ((measure j).val (μ s).see - (measure j).val (μ t).see))
        (fun _ => 0) (fun j _ => by simpa using ((hj j).sub_const ((measure j).val (μ t).see)).const_mul (still (fun j => (measure j).val (μ t).see) j)) k le_rfl
      have high := limit (fun s j => still (fun j => (measure j).val (μ s).see) j * ((measure j).val (μ t).see - (measure j).val (μ s).see))
        (fun _ => 0) (fun j jk => by simpa using (st j jk).mul ((hj j).const_sub ((measure j).val (μ t).see))) k le_rfl
      rw [sum_none] at low high
      have low' := low.const_add (held fun j => (measure j).val (μ t).see)
      have high' := high.const_sub (held fun j => (measure j).val (μ t).see)
      rw [add_zero] at low'
      rw [sub_zero] at high'
      exact tendsto_of_tendsto_of_tendsto_of_le_of_le low' high' (fun s => even.1 _ _)
        (fun s => by have := even.1 (fun j => (measure j).val (μ s).see) (fun j => (measure j).val (μ t).see); simp only; linarith)
    | carries mass =>
      change ContinuousOn (fun s => mass * dot k (fun j => (measure j).rate n (μ s).see (μ s).v) (fun j => (measure j).rate n (μ s).see (μ s).v) / 2) (Icc a b)
      refine (continuousOn_const.mul ?_).div_const 2
      exact sum_cont fun j _ => (rate_cont c.speeds (measure j)).mul (rate_cont c.speeds (measure j))
    | rubs most => exact continuousOn_const
    | bounds lo hi => exact continuousOn_const
    | passes w => exact continuousOn_const
    | gives u => exact continuousOn_const
    | sets x y z => exact continuousOn_const

/-- **Energy over time.** Over a stretch, what a model keeps at the end less what it kept at the start is what came in
from outside less what was lost. -/
theorem energy_over_time {n : ℕ} {parts : List (Part ℝ G)} {o : ℝ → Outside ℝ} {μ : ℝ → Moment ℝ G} {w : Part ℝ G → ℝ → ℝ}
    {a b : ℝ} {few : Set ℝ} (c : Stretch n parts o μ w a b few)
    (sums : IntervalIntegrable (gained n parts o μ w) volume a b) :
    kept n parts o μ b - kept n parts o μ a = ∫ t in a..b, gained n parts o μ w t := by
  have cont : ContinuousOn (kept n parts o μ) (Icc a b) := by
    unfold kept energy
    simp only [total_map]
    exact total_cont fun p m => part_cont c m
  refine (integral_eq_of_hasDerivAt_off_countable_of_le _ _ c.order c.countable cont ?_ sums).symm
  intro t ht
  have near : ∀ᶠ s in 𝓝 t, (μ s).gone = (μ t).gone := by
    filter_upwards [Icc_mem_nhds ht.1.1 ht.1.2] with s hs
    rw [c.gone s hs, c.gone t (Ioo_subset_Icc_self ht.1)]
  have d : HasDerivAt (fun s => total parts fun p => (p.now n (μ s) (o s)).holds n (μ s))
      (total parts fun p => (p.now n (μ t) (o t)).keeps n (μ t) + p.stirs (w p t) n (μ t) (o t)) t :=
    total_deriv fun p m => part_deriv (c.runs t ht) (c.even p m) near (c.stirred p m t ht)
  have balance := power_balance (c.solves t ht.1)
  have e : gained n parts o μ w t = total parts fun p => (p.now n (μ t) (o t)).keeps n (μ t) + p.stirs (w p t) n (μ t) (o t) := by
    unfold gained
    rw [balance, total_add]
    simp only [total_map]; ring
  rw [e]
  unfold kept energy
  simp only [total_map]
  exact d

/-- **A model that is left alone never keeps more than it did.** Over a stretch in which nothing is given or set, no law
is made stronger and every law is well formed. -/
theorem energy_never_grows {n : ℕ} {parts : List (Part ℝ G)} {o : ℝ → Outside ℝ} {μ : ℝ → Moment ℝ G}
    {a b : ℝ} {few : Set ℝ} (c : Stretch n parts o μ (fun _ _ => 0) a b few)
    (sums : IntervalIntegrable (gained n parts o μ fun _ _ => 0) volume a b)
    (closed : ∀ p ∈ parts, ∀ t ∈ Ioo a b, (p.shape.now n (μ t) (o t)).Closed ∧ (p.shape.now n (μ t) (o t)).Sound p.k) :
    kept n parts o μ b ≤ kept n parts o μ a := by
  have e := energy_over_time c sums
  have sign : (∫ t in a..b, gained n parts o μ (fun _ _ => 0) t) ≤ 0 := by
    have : 0 ≤ ∫ t in a..b, -gained n parts o μ (fun _ _ => 0) t := by
      refine intervalIntegral.integral_nonneg_of_ae_restrict c.order ?_
      have inner : ∀ᵐ t ∂(volume.restrict (Icc a b)), t ∈ Ioo a b := by
        rw [← restrict_Ioo_eq_restrict_Icc]
        exact ae_restrict_mem measurableSet_Ioo
      filter_upwards [inner] with t ht
      have s := c.solves t ht
      have brings : total (parts.map fun p => p.now n (μ t) (o t)) (fun el => el.brings n (μ t)) = 0 := by
        rw [total_map, total_same (g := fun _ => (0 : ℝ)), total_none]
        intro p m
        unfold Element.brings
        split
        · rfl
        · exact law_closed (closed p m t ht).1 _ _
      have stirs : total parts (fun p => p.stirs 0 n (μ t) (o t)) = 0 := by
        rw [total_same (g := fun _ => (0 : ℝ)), total_none]
        intro p _
        unfold Part.stirs
        split
        · rfl
        · split <;> simp
      have loses : 0 ≤ total (parts.map fun p => p.now n (μ t) (o t)) (fun el => el.loses n (μ t)) := by
        refine total_nonneg fun el m => ?_
        obtain ⟨p, hp, rfl⟩ := List.mem_map.1 m
        exact element_loses n _ _ (closed p hp t ht).2 (s.1 _ m)
      simp only [gained, brings, stirs, Pi.zero_apply]
      linarith
    rw [intervalIntegral.integral_neg] at this
    linarith
  linarith

/-- How a model that is left alone goes from one energy to another: over stretches, and over events at which something
lets go or lands. -/
inductive Goes (n : ℕ) : ℝ → ℝ → Prop
  | rest (e : ℝ) : Goes n e e
  | stretch {parts : List (Part ℝ G)} {o : ℝ → Outside ℝ} {μ : ℝ → Moment ℝ G} {a b : ℝ} {few : Set ℝ}
      (c : Stretch n parts o μ (fun _ _ => 0) a b few) (sums : IntervalIntegrable (gained n parts o μ fun _ _ => 0) volume a b)
      (closed : ∀ p ∈ parts, ∀ t ∈ Ioo a b, (p.shape.now n (μ t) (o t)).Closed ∧ (p.shape.now n (μ t) (o t)).Sound p.k) :
      Goes n (kept n parts o μ a) (kept n parts o μ b)
  | lets_go {model : List (Element ℝ G)} {μ ν : Moment ℝ G} (see : ν.see = μ.see) (v : ν.v = μ.v)
      (more : ∀ g, μ.gone g = true → ν.gone g = true) (none_less : ∀ el ∈ model, 0 ≤ el.holds n μ) :
      Goes n (energy n model μ) (energy n model ν)
  | lands {model : List (Element ℝ G)} {μ ν : Moment ℝ G} (see : ν.see = μ.see) (gone : ν.gone = μ.gone)
      (p : ℕ → ℕ → ℝ) (jumps : ∀ el ∈ model, el.Jumps n μ ν.v (p el.id))
      (cancel : ∀ i, i < n → push model { μ with eff := p } i = 0) (backs : ∀ el ∈ model, el.back.getD 0 ≤ 1) :
      Goes n (energy n model μ) (energy n model ν)
  | andThen {x y z : ℝ} (one : Goes n x y) (two : Goes n y z) : Goes n x z

/-- **No energy from nothing, over any time.** Through any number of stretches and events, a model that is left alone
never keeps more than it did. -/
theorem left_alone_never_gains {n : ℕ} {x y : ℝ} (g : Goes (G := G) n x y) : y ≤ x := by
  induction g with
  | rest e => exact le_rfl
  | stretch c sums closed => exact energy_never_grows c sums closed
  | lets_go see v more none_less => exact letting_go_loses see v more none_less
  | lands see gone p jumps cancel backs => exact jump_loses see gone p jumps cancel backs
  | andThen _ _ one two => exact two.trans one

#print axioms Phys.sum_deriv
#print axioms Phys.sum_cont
#print axioms Phys.total_deriv
#print axioms Phys.total_cont
#print axioms Phys.total_map
#print axioms Phys.held_deriv
#print axioms Phys.val_runs
#print axioms Phys.gain_times
#print axioms Phys.gain_plus
#print axioms Phys.rate_runs
#print axioms Phys.val_cont
#print axioms Phys.rate_cont
#print axioms Phys.part_deriv
#print axioms Phys.part_cont
#print axioms Phys.energy_over_time
#print axioms Phys.energy_never_grows
#print axioms Phys.left_alone_never_gains
end Phys
