import Turned
/-! Several parts, each with its place: what keeps them apart, and what stands for them. Core Lean only. -/
namespace Geo
open Lean Grind
attribute [local instance] Ring.intCast Semiring.natCast
variable {K : Type} [Number K]

/-- Any two different parts keep `d` apart. The parts are numbered. -/
def Fits (d : K) (n : Nat) (S : Nat → V K → Prop) : Prop := ∀ i j, i < n → j < n → i ≠ j → Apart d (S i) (S j)
/-- All the parts together, as one set of points. -/
def Together (n : Nat) (S : Nat → V K → Prop) (v : V K) : Prop := ∃ i, i < n ∧ S i v
/-- Checking each pair once is enough. -/
theorem apart_comm {d : K} {S T : V K → Prop} (h : Apart d S T) : Apart d T S := fun v w a b => by rw [dist_comm]; exact h w v b a
theorem fits_once {d : K} {n : Nat} {S : Nat → V K → Prop} (h : ∀ i j, i < j → j < n → Apart d (S i) (S j)) : Fits d n S := by
  intro i j hi hj ne
  rcases Nat.lt_or_gt_of_ne ne with l | l
  · exact h i j l hj
  · exact apart_comm (h j i l hi)
/-- What is proved for the parts holds for what stands for them, less twice what each may be off. -/
theorem fits_carries {d e : K} {n : Nat} {M S : Nat → V K → Prop} (hd : 0 ≤ d) (r : ∀ i, i < n → Represents (M i) (S i) e)
    (h : Fits (d + e + e) n S) : Fits d n M := fun i j hi hj ne => (r i hi).apart (r j hj) hd (h i j hi hj ne)
/-- An assembly moved as a whole fits as before. -/
theorem fits_moved {d : K} {n : Nat} {S : Nat → V K → Prop} {T U : V K → V K} (m : Motion 1 T U) (h : Fits d n S) :
    Fits d n (fun i v => S i (U v)) := by
  intro i j hi hj ne v w a b
  have q := m.dist (U v) (U w); rw [m.redo, m.redo] at q; rw [q]
  have := h i j hi hj ne _ _ a b; grind

/-- Half of what `join_not_enough` denies does hold: joined, no material is lost and none appears from nowhere. -/
theorem together_material {e : K} {n : Nat} {M S : Nat → V K → Prop} (r : ∀ i, i < n → Represents (M i) (S i) e) :
    (∀ v, Together n M v → Grown (Together n S) e v) ∧ ∀ v, Together n S v → Grown (Together n M) e v := by
  constructor
  · intro v ⟨i, hi, a⟩; obtain ⟨w, b, d⟩ := (r i hi).filled v a; exact ⟨w, ⟨i, hi, b⟩, d⟩
  · intro v ⟨i, hi, a⟩; obtain ⟨w, b, d⟩ := (r i hi).kept v a; exact ⟨w, ⟨i, hi, b⟩, d⟩
theorem together_air {e d : K} (he : 0 ≤ e) (hd : e + e < d) {n : Nat} {M S : Nat → V K → Prop} (r : ∀ i, i < n → Represents (M i) (S i) e)
    (f : Fits d n S) (v : V K) (h : ¬ Together n M v) : ∃ w, ¬ Together n S w ∧ dist v w ≤ e*e := by
  have no : ∀ i, i < n → ¬ M i v := fun i hi a => h ⟨i, hi, a⟩
  by_cases c : ∃ i, i < n ∧ ∃ x, S i x ∧ dist v x ≤ e*e
  · obtain ⟨i, hi, x, a, dx⟩ := c
    obtain ⟨w, b, dw⟩ := (r i hi).empty v (no i hi)
    refine ⟨w, fun ⟨j, hj, k⟩ => ?_, dw⟩
    by_cases ij : i = j
    · subst ij; exact b k
    · have far := f i j hi hj ij x w a k
      rw [dist_comm] at dx
      have near := dist_step he he dx dw
      have := le_of_sq_le (a := d) (b := e + e) (by grind) (by grind); grind
  · refine ⟨v, fun ⟨j, hj, k⟩ => c ⟨j, hj, v, k, ?_⟩, ?_⟩ <;> rw [dist_self] <;> exact OrderedRing.mul_nonneg he he
/-- **Where the parts keep more than four times what a mesh may be off, the meshes together stand for the parts together.**
With less, a gap can close: `join_not_enough`. -/
theorem together_represents {e d : K} (he : 0 ≤ e) (hd : e + e + e + e < d) {n : Nat} {M S : Nat → V K → Prop}
    (r : ∀ i, i < n → Represents (M i) (S i) e) (f : Fits d n S) : Represents (Together n M) (Together n S) e := by
  obtain ⟨a, b⟩ := together_material r
  have g : Fits (d - e - e) n M := fits_carries (by grind) r (by rwa [show d - e - e + e + e = d by grind])
  exact ⟨he, a, b, together_air he (by grind) r f, together_air he (by grind) (fun i hi => (r i hi).symm) g⟩
end Geo

#print axioms Geo.apart_comm
#print axioms Geo.fits_once
#print axioms Geo.fits_carries
#print axioms Geo.fits_moved
#print axioms Geo.together_material
#print axioms Geo.together_air
#print axioms Geo.together_represents
