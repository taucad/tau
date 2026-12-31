import Core
/-!
# Parts combine, and their order does not matter

A model is a list of elements, each of one measure or several, and two models are put together by putting their lists together. What the whole means
does not depend on the order of the elements. What two parts push with at a coordinate is the sum of what each pushes
with. Two parts that share no coordinate are solved together exactly when each is solved alone.
-/
namespace Phys
open Lean Grind
variable {K : Type} [Number K] {G : Type}

/-- A model with nothing in it is solved at every moment. -/
theorem solves_empty (n : Nat) (μ : Moment K G) : Solves n ([] : List (Element K G)) μ :=
  ⟨fun _ h => (nomatch h), fun _ _ => rfl⟩

/-- **The order of the elements does not matter.** -/
theorem solves_reordered {n : Nat} {a b : List (Element K G)} (p : a.Perm b) (μ : Moment K G) :
    Solves n a μ ↔ Solves n b μ := by
  constructor
  · intro s
    exact ⟨fun el h => s.1 el (p.mem_iff.2 h), fun i hi => by unfold push; rw [← total_perm p]; exact s.2 i hi⟩
  · intro s
    exact ⟨fun el h => s.1 el (p.mem_iff.1 h), fun i hi => by unfold push; rw [total_perm p]; exact s.2 i hi⟩

/-- So two parts can be put together either way round. -/
theorem solves_either_way (n : Nat) (a b : List (Element K G)) (μ : Moment K G) :
    Solves n (a ++ b) μ ↔ Solves n (b ++ a) μ :=
  solves_reordered List.perm_append_comm μ

/-- **Efforts add.** What two parts push with at a coordinate is the sum of what each pushes with. -/
theorem push_together (a b : List (Element K G)) (μ : Moment K G) (i : Nat) :
    push (a ++ b) μ i = push a μ i + push b μ i := total_append a b _

/-- A part pushes with nothing at a coordinate that none of its measures depends on. -/
theorem push_nothing {a : List (Element K G)} {μ : Moment K G} {i : Nat}
    (h : ∀ el ∈ a, ∀ j, j < el.k → (el.measure j).row μ.see i = 0) : push a μ i = 0 := by
  unfold push
  rw [total_same (g := fun _ => (0 : K)) (fun el m => by
    unfold Element.push
    exact sum_zero (fun j hj => by rw [h el m j hj]; grind))]
  exact total_none a

/-- **Parts that share no coordinate do not disturb each other.** If the first part depends only on the coordinates
below `k` and the second only on those from `k` on, the two together are solved exactly when each is. -/
theorem solves_apart {n k : Nat} {a b : List (Element K G)} {μ : Moment K G}
    (first : ∀ el ∈ a, ∀ i, k ≤ i → ∀ j, j < el.k → (el.measure j).row μ.see i = 0)
    (second : ∀ el ∈ b, ∀ i, i < k → ∀ j, j < el.k → (el.measure j).row μ.see i = 0) :
    Solves n (a ++ b) μ ↔ Solves n a μ ∧ Solves n b μ := by
  have split : ∀ i, (push a μ i = 0 ∧ push b μ i = 0) ↔ push (a ++ b) μ i = 0 := by
    intro i
    rw [push_together]
    by_cases c : i < k
    · have := push_nothing (fun el m => second el m i c); grind
    · have := push_nothing (fun el m => first el m i (by omega)); grind
  constructor
  · intro s
    exact ⟨⟨fun el h => s.1 el (List.mem_append_left b h), fun i hi => ((split i).2 (s.2 i hi)).1⟩,
      ⟨fun el h => s.1 el (List.mem_append_right a h), fun i hi => ((split i).2 (s.2 i hi)).2⟩⟩
  · intro s
    refine ⟨fun el h => ?_, fun i hi => (split i).1 ⟨s.1.2 i hi, s.2.2 i hi⟩⟩
    cases List.mem_append.1 h with
    | inl h => exact s.1.1 el h
    | inr h => exact s.2.1 el h

/-- **The accounts of two parts add,** whatever is counted: energy kept, heat lost or power brought in. -/
theorem accounts_together (a b : List (Element K G)) (f : Element K G → K) :
    total (a ++ b) f = total a f + total b f := total_append a b f

#print axioms Phys.solves_empty
#print axioms Phys.solves_reordered
#print axioms Phys.solves_either_way
#print axioms Phys.push_together
#print axioms Phys.push_nothing
#print axioms Phys.solves_apart
#print axioms Phys.accounts_together
end Phys
