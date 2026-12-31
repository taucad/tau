import Signals
/-!
# What a solver is given

A solver says of each part whether it takes it. It is handed a whole model or none of it: when it takes every part it
is given the model as it was written, and otherwise it is given nothing and the parts that it does not take are
named. Nothing is left out without a word.
-/
namespace Phys
open Lean Grind
set_option linter.unusedSectionVars false
variable {K : Type} [Number K] {G : Type}

/-- A solver, as far as a model can tell: which parts it takes. -/
structure Solver (K : Type) (G : Type) where
  takes : Part K G → Bool

/-- Handing a model over: the model, or the parts that are not taken. -/
def hand (s : Solver K G) (model : List (Part K G)) : Except (List (Part K G)) (List (Part K G)) :=
  match model.filter (fun p => !s.takes p) with
  | [] => .ok model
  | p :: rest => .error (p :: rest)

/-- **What a solver is given is all of what was said,** in the order in which it was said. -/
theorem given_is_all {s : Solver K G} {model given : List (Part K G)} (h : hand s model = .ok given) : given = model := by
  unfold hand at h
  split at h
  · cases h; rfl
  · cases h

/-- **A model is given exactly when every part of it is taken.** -/
theorem given_iff_taken (s : Solver K G) (model : List (Part K G)) :
    hand s model = .ok model ↔ ∀ p ∈ model, s.takes p = true := by
  unfold hand
  constructor
  · intro h p m
    split at h
    · rename_i e
      apply Classical.byContradiction
      intro no
      have : p ∈ model.filter (fun p => !s.takes p) := List.mem_filter.2 ⟨m, by simp only [Bool.not_eq_true] at no; simp only [no, Bool.not_false]⟩
      rw [e] at this
      exact nomatch this
    · cases h
  · intro h
    have : model.filter (fun p => !s.takes p) = [] :=
      List.filter_eq_nil_iff.2 (fun p m => by simp only [h p m, Bool.not_true, Bool.false_eq_true, not_false_eq_true])
    rw [this]

/-- **A refusal names what is left out, all of it and nothing else.** The list is not empty, and a part is on it
exactly when it is in the model and the solver does not take it. -/
theorem refusal_names {s : Solver K G} {model left : List (Part K G)} (h : hand s model = .error left) :
    left ≠ [] ∧ ∀ p, p ∈ left ↔ (p ∈ model ∧ s.takes p = false) := by
  unfold hand at h
  split at h
  · cases h
  · rename_i q rest e
    cases h
    refine ⟨fun x => (nomatch x), fun p => ?_⟩
    rw [← e, List.mem_filter]
    constructor
    · intro ⟨m, t⟩; exact ⟨m, by cases c : s.takes p <;> simp_all⟩
    · intro ⟨m, t⟩; exact ⟨m, by simp only [t, Bool.not_false]⟩

/-- **What is given means what was written.** -/
theorem given_means_the_same {s : Solver K G} {model given : List (Part K G)} (h : hand s model = .ok given) (n : Nat)
    (o : Outside K) (μ : Moment K G) : Holds n given o μ ↔ Holds n model o μ := by
  rw [given_is_all h]

/-- A solver that takes less is handed less often, and never something else: when two solvers agree on every part
of a model, they are handed the same. -/
theorem hand_same {s t : Solver K G} {model : List (Part K G)} (agree : ∀ p ∈ model, s.takes p = t.takes p) :
    hand s model = hand t model := by
  unfold hand
  have : model.filter (fun p => !s.takes p) = model.filter (fun p => !t.takes p) :=
    List.filter_congr (fun p m => by rw [agree p m])
  rw [this]

#print axioms Phys.given_is_all
#print axioms Phys.given_iff_taken
#print axioms Phys.refusal_names
#print axioms Phys.given_means_the_same
#print axioms Phys.hand_same
end Phys
