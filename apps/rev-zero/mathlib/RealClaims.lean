import Mathlib.MeasureTheory.Measure.Lebesgue.Basic
import Mathlib.MeasureTheory.Constructions.Pi
import RealNumbers
/-! An accepted claim is about shapes in real space, with ordinary distance and Mathlib's volume. -/
namespace Geo
open MeasureTheory

/-- An accepted claim is about shapes in real space, at every real setting of the sliders. -/
theorem claim_real (w : Box) (t : Tree) (c : Claim) (h : c.check w t = true) : c.means ℝ w := claim_sound w t c h

/-- A point of space, with the sliders where the box has them. -/
noncomputable def place (w : Box) (v : Fin 3 → ℝ) : Nat → ℝ :=
  fun i => if h : i < 3 then v ⟨i, h⟩ else ((w.at i).lo : ℝ)
/-- Mathlib's volume of a set of points, in cubic ticks. -/
noncomputable def real_volume (w : Box) (S : (Nat → ℝ) → Prop) : ℝ := (MeasureTheory.volume {v | S (place w v)}).toReal

theorem box_eq (w b : Box) (hs : ∀ i, 3 ≤ i → (b.at i).has (place w 0 i)) :
    {v | b.has (place w v)} = Set.Icc (fun i : Fin 3 => ((b.at i).lo : ℝ)) (fun i => ((b.at i).hi : ℝ)) := by
  ext v
  simp only [Set.mem_ofPred_eq, Set.mem_Icc, Pi.le_def]
  constructor
  · intro h
    exact ⟨fun i => by have := (h i).1; simpa [place, i.2] using this, fun i => by have := (h i).2; simpa [place, i.2] using this⟩
  · intro ⟨h1, h2⟩ i
    by_cases c : i < 3
    · have a := h1 ⟨i, c⟩; have b := h2 ⟨i, c⟩
      constructor
      · simpa [place, c] using a
      · simpa [place, c] using b
    · have := hs i (by omega); simpa [place, c] using this

theorem finite_box (w : Box) : MeasureTheory.volume {v | w.has (place w v)} ≠ ⊤ := by
  apply ne_top_of_le_ne_top (b := MeasureTheory.volume (Set.Icc (fun i : Fin 3 => ((w.at i).lo : ℝ)) (fun i => ((w.at i).hi : ℝ))))
  · exact isCompact_Icc.measure_ne_top
  · apply measure_mono
    intro v h
    exact ⟨fun i => by have := (h i).1; simpa [place, i.2] using this, fun i => by have := (h i).2; simpa [place, i.2] using this⟩

/-- Mathlib's volume is a content in the sense the checker's theorem needs, once the sliders stand still. -/
theorem real_content (w : Box) (still : ∀ i, 3 ≤ i → (w.at i).hi = (w.at i).lo) : Content w (real_volume w) where
  mono S T st tw := ENNReal.toReal_mono
    (ne_top_of_le_ne_top (finite_box w) (measure_mono fun v h => tw _ h)) (measure_mono fun v h => st _ h)
  split S i m hi sw := by
    have ms : MeasurableSet {v : Fin 3 → ℝ | v ⟨i, hi⟩ ≤ (m : ℝ)} := measurableSet_le (measurable_pi_apply _) measurable_const
    have e := measure_inter_add_sdiff (μ := MeasureTheory.volume) {v | S (place w v)} ms
    have f : MeasureTheory.volume {v | S (place w v)} ≠ ⊤ := ne_top_of_le_ne_top (finite_box w) (measure_mono fun v h => sw _ h)
    have a : MeasureTheory.volume ({v | S (place w v)} ∩ {v : Fin 3 → ℝ | v ⟨i, hi⟩ ≤ (m : ℝ)}) ≠ ⊤ := ne_top_of_le_ne_top f (measure_mono Set.inter_subset_left)
    have b : MeasureTheory.volume ({v | S (place w v)} \ {v : Fin 3 → ℝ | v ⟨i, hi⟩ ≤ (m : ℝ)}) ≠ ⊤ := ne_top_of_le_ne_top f (measure_mono Set.sdiff_subset)
    unfold real_volume
    rw [← e, ENNReal.toReal_add a b]
    congr 2 <;> congr 1 <;> ext v <;> simp [place, hi]
  cell b ok sub := by
    have hs : ∀ i, 3 ≤ i → (b.at i).has (place w 0 i) := by
      intro i hi
      have o := ok.2 i
      have lo := sub (fun j => ((b.at j).lo : ℝ)) (fun j => ⟨le_refl _, Int.cast_le.2 (ok.2 j)⟩) i
      have hi' := sub (fun j => ((b.at j).hi : ℝ)) (fun j => ⟨Int.cast_le.2 (ok.2 j), le_refl _⟩) i
      have st := still i hi
      have a : (w.at i).lo ≤ (b.at i).lo := Int.cast_le.1 lo.1
      have c : (b.at i).hi ≤ (w.at i).hi := Int.cast_le.1 hi'.2
      have d : (b.at i).lo = (w.at i).lo := by omega
      have e : (b.at i).hi = (w.at i).lo := by omega
      have n : ¬ i < 3 := by omega
      constructor
      · simp only [place, n, dite_false]; exact_mod_cast le_of_eq d
      · simp only [place, n, dite_false]; exact_mod_cast le_of_eq e.symm
    unfold real_volume
    have le : (fun i : Fin 3 => ((b.at i).lo : ℝ)) ≤ (fun i : Fin 3 => ((b.at i).hi : ℝ)) := fun i => Int.cast_le.2 (ok.2 i)
    rw [box_eq w b hs, Real.volume_Icc_pi_toReal le, Fin.prod_univ_three]
    simp only [Box.cells, Box.side]
    norm_cast

/-- The two numbers the checker returns enclose the true volume of the solid. -/
theorem volume_real (w : Box) (e : E) (t : Tree) (lo hi : Int) (ok : w.ok) (still : ∀ i, 3 ≤ i → (w.at i).hi = (w.at i).lo)
    (h : Geo.volume e.norm t w = some (lo, hi)) :
    (lo : ℝ) ≤ real_volume w (fun p => w.has p ∧ e.solid p) ∧ real_volume w (fun p => w.has p ∧ e.solid p) ≤ (hi : ℝ) :=
  volume_sound (real_content w still) e t lo hi ok h

/-- The checker's distance is the ordinary one. -/
theorem clear_real (w : Box) (t : Tree) (a b : E) (d : Nat) (h : (Claim.clear a b d).check w t = true)
    (p q : Nat → ℝ) (hp : w.has p) (hq : w.has q) (s : SameSliders p q) (ha : a.solid p) (hb : b.solid q) :
    (d : ℝ) ≤ Real.sqrt ((p 0 - q 0) ^ 2 + (p 1 - q 1) ^ 2 + (p 2 - q 2) ^ 2) := by
  have k := claim_real w t _ h p q hp hq s ha hb
  apply Real.le_sqrt_of_sq_le
  simp only [dist2] at k
  have : (((d : Int) : ℝ)) = (d : ℝ) := by norm_cast
  nlinarith [k, this]
end Geo

#print axioms Geo.claim_real
#print axioms Geo.box_eq
#print axioms Geo.finite_box
#print axioms Geo.real_content
#print axioms Geo.volume_real
#print axioms Geo.clear_real
