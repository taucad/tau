import Mathlib.MeasureTheory.Measure.Lebesgue.Basic
import Mathlib.MeasureTheory.Constructions.Pi
import RealNumbers
import Volume
/-! Mathlib's volume measures in the sense of the base. So the bounds of the checker enclose the true volume. -/
namespace Geo
open MeasureTheory

def pt (v : Fin 3 → ℝ) : V ℝ := ⟨v 0, v 1, v 2⟩
/-- Mathlib's volume, in cubic ticks. -/
noncomputable def vol (S : V ℝ → Prop) : ℝ := (MeasureTheory.volume {v | S (pt v)}).toReal
theorem cube_eq (b : Box) : {v | ∀ i, i < 3 → (b.at i).has ((pt v).at i)} =
    Set.Icc (fun i : Fin 3 => ((b.at i).lo : ℝ)) (fun i => ((b.at i).hi : ℝ)) := by
  ext v
  simp only [Set.mem_ofPred_eq, Set.mem_Icc, Pi.le_def]
  constructor
  · intro h; constructor <;> intro i
    · fin_cases i <;> [exact (h 0 (by omega)).1; exact (h 1 (by omega)).1; exact (h 2 (by omega)).1]
    · fin_cases i <;> [exact (h 0 (by omega)).2; exact (h 1 (by omega)).2; exact (h 2 (by omega)).2]
  · intro ⟨h1, h2⟩ i hi
    match i, hi with
    | 0, _ => exact ⟨h1 0, h2 0⟩
    | 1, _ => exact ⟨h1 1, h2 1⟩
    | 2, _ => exact ⟨h1 2, h2 2⟩
theorem finite_of (S : V ℝ → Prop) (h : Bounded S) : MeasureTheory.volume {v | S (pt v)} ≠ ⊤ := by
  obtain ⟨b, hb⟩ := h
  have : {v | S (pt v)} ⊆ Set.Icc (fun i : Fin 3 => ((b.at i).lo : ℝ)) (fun i => ((b.at i).hi : ℝ)) := by
    rw [← cube_eq]; exact fun v hv => hb _ hv
  exact ne_top_of_le_ne_top (by simp [Real.volume_Icc_pi, ENNReal.prod_ne_top]) (measure_mono this)
theorem real_measure : Measure vol where
  mono S T h bT := ENNReal.toReal_mono (finite_of T bT) (measure_mono fun v hv => h _ hv)
  split S i m hi bS := by
    have hm : MeasurableSet {v : Fin 3 → ℝ | (pt v).at i ≤ (m : ℝ)} := by
      have c : Continuous fun v : Fin 3 → ℝ => (pt v).at i := by
        match i, hi with | 0, _ | 1, _ | 2, _ => exact continuous_apply _
      exact (isClosed_le c continuous_const).measurableSet
    have f := finite_of S bS
    have e := measure_inter_add_sdiff {v | S (pt v)} hm (μ := MeasureTheory.volume)
    unfold vol
    rw [← e, ENNReal.toReal_add (ne_top_of_le_ne_top f (measure_mono Set.inter_subset_left)) (ne_top_of_le_ne_top f (measure_mono Set.sdiff_subset))]
    rfl
  cell b ok := by
    unfold vol; rw [cube_eq, Real.volume_Icc_pi, ENNReal.toReal_prod]
    have h : ∀ i, (0:ℝ) ≤ ((b.at i).hi : ℝ) - ((b.at i).lo : ℝ) := fun i => sub_nonneg.2 (by exact_mod_cast ok.2 i)
    simp only [Fin.prod_univ_three, ENNReal.toReal_ofReal (h _), Box.cells, Box.side]; push_cast; rfl
end Geo

#print axioms Geo.cube_eq
#print axioms Geo.finite_of
#print axioms Geo.real_measure
