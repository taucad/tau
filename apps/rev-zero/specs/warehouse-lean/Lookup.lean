import Pins
/-!
# Looking a part up

The search gives every part a score against the words asked for, drops those that score nothing, puts the rest in
order (higher score first, and the lower id first among equals) and gives the first few. A part is its id here, a
number; `score` is any function of it, so the proofs hold for every way of scoring, the measured one included.

Proved: every answer is in the library and scores something (`find_sound`); there are no more than were asked for
(`find_limit`); no part left out would come before a part given (`find_best`); when few parts match, all are given
(`find_all_when_few`); and the answer does not depend on the order of the library's files (`find_reordered`).
Not proved, because it is not a rule: that the right part scores highest. That is measured.
-/
namespace Warehouse

variable (score : Nat → Nat)

/-- `a` comes before `b` in an answer. -/
def before (a b : Nat) : Bool := decide (score b < score a) || (decide (score a = score b) && decide (a ≤ b))

def find (library : List Nat) (limit : Nat) : List Nat :=
  ((library.filter fun p => decide (0 < score p)).mergeSort (before score)).take limit

theorem before_trans (a b c : Nat) (h1 : before score a b = true) (h2 : before score b c = true) :
    before score a c = true := by
  simp only [before, Bool.or_eq_true, Bool.and_eq_true, decide_eq_true_eq] at *
  omega

theorem before_total (a b : Nat) : (before score a b || before score b a) = true := by
  simp only [before, Bool.or_eq_true, Bool.and_eq_true, decide_eq_true_eq]
  omega

theorem before_anti (a b : Nat) (h1 : before score a b = true) (h2 : before score b a = true) : a = b := by
  simp only [before, Bool.or_eq_true, Bool.and_eq_true, decide_eq_true_eq] at *
  omega

theorem find_sound (library : List Nat) (limit p : Nat) (h : p ∈ find score library limit) :
    p ∈ library ∧ 0 < score p := by
  have h1 := (List.take_sublist limit _).mem h
  have h2 := (List.mergeSort_perm _ (before score)).mem_iff.mp h1
  simpa using h2

theorem find_limit (library : List Nat) (limit : Nat) : (find score library limit).length ≤ limit := by
  unfold find
  rw [List.length_take]
  exact Nat.min_le_left _ _

/-- **Nothing that was left out would come before anything that was given.** -/
theorem find_best (library : List Nat) (limit p q : Nat) (hp : p ∈ library) (hs : 0 < score p)
    (hout : p ∉ find score library limit) (hq : q ∈ find score library limit) : before score q p = true := by
  unfold find at hout hq
  generalize hl : (library.filter fun p => decide (0 < score p)).mergeSort (before score) = sorted at hout hq
  have hsorted : sorted.Pairwise (fun a b => before score a b = true) := by
    rw [← hl]
    exact List.pairwise_mergeSort (before_trans score) (before_total score) _
  have hmem : p ∈ sorted := by
    rw [← hl]
    exact (List.mergeSort_perm _ (before score)).mem_iff.mpr (by simpa using ⟨hp, hs⟩)
  rw [← List.take_append_drop limit sorted] at hsorted hmem
  rcases List.mem_append.mp hmem with h | h
  · exact absurd h hout
  · exact (List.pairwise_append.mp hsorted).2.2 q hq p h

/-- When no more parts match than were asked for, every part that matches is given. -/
theorem find_all_when_few (library : List Nat) (limit p : Nat)
    (hfew : (library.filter fun p => decide (0 < score p)).length ≤ limit) (hp : p ∈ library) (hs : 0 < score p) :
    p ∈ find score library limit := by
  unfold find
  rw [List.take_of_length_le (by rw [(List.mergeSort_perm _ _).length_eq]; exact hfew)]
  exact (List.mergeSort_perm _ (before score)).mem_iff.mpr (by simpa using ⟨hp, hs⟩)

/-- **The same library in another order of files gives the same answer.** -/
theorem find_reordered (a b : List Nat) (limit : Nat) (h : a.Perm b) : find score a limit = find score b limit := by
  unfold find
  rw [eq_of_perm_sorted (before score) (before_anti score) _ _
    (((List.mergeSort_perm _ _).trans (h.filter _)).trans (List.mergeSort_perm _ _).symm)
    (List.pairwise_mergeSort (before_trans score) (before_total score) _)
    (List.pairwise_mergeSort (before_trans score) (before_total score) _)]

#print axioms Warehouse.before_trans
#print axioms Warehouse.before_total
#print axioms Warehouse.before_anti
#print axioms Warehouse.find_sound
#print axioms Warehouse.find_limit
#print axioms Warehouse.find_best
#print axioms Warehouse.find_all_when_few
#print axioms Warehouse.find_reordered

end Warehouse
