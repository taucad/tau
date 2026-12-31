/-!
Estimate — when a drag may be drawn between two of the kernel's answers (`apps/ui/app/utils/estimate-rules.ts`).

A drag holds the kernel's answers to it, newest first, each with the dragged parameter's value and the structure of its
table. Contents, parameters and structures are compared for being the same only, so they are numbers here; values are
compared by size only, so whole numbers stand for them, and the doubles of the TypeScript compare the same. It is checked
against this model through the goldens `TableWaitOracle.lean` writes (`estimate-rules.differential.test.ts`). That the
facts are gathered rightly is the caller's part and not modelled.

The runner takes the theorems of one directory from one namespace, which is why this one is `TableWait`.
-/
namespace TableWait

/-- What is known of a drag before its answers are combined. -/
structure Drag where
  /-- The table of the newest answer, and the one each pane shows. -/
  newest : Nat
  shown : List Nat
  isRefused : Bool
  /-- The parameters in which each earlier answer differs from the newest. -/
  changed : List (List Nat)
  isFirstOrder : Nat → Bool

/-- The parameter a drag may be estimated for. -/
def estimatedParameter (d : Drag) : Option Nat :=
  if d.isRefused || d.shown.any (· != d.newest) then none
  else match d.changed.flatten with
    | [] => none
    | p :: rest => if rest.all (· == p) && d.isFirstOrder p then some p else none

/--
There is one exactly where every pane shows the newest answer, none has refused an estimate, the answers differ in this
one parameter and in no other, and it is `first-order`.
-/
theorem estimated_iff (d : Drag) (p : Nat) : estimatedParameter d = some p ↔
    (∀ s ∈ d.shown, s = d.newest) ∧ d.isRefused = false ∧ (∃ c ∈ d.changed, p ∈ c) ∧
      (∀ c ∈ d.changed, ∀ q ∈ c, q = p) ∧ d.isFirstOrder p = true := by
  have some_ : (∃ c ∈ d.changed, p ∈ c) ↔ p ∈ d.changed.flatten := by simp [List.mem_flatten]
  have all_ : (∀ c ∈ d.changed, ∀ q ∈ c, q = p) ↔ ∀ q ∈ d.changed.flatten, q = p := by
    simp only [List.mem_flatten]
    exact ⟨fun h q ⟨c, hc, hq⟩ => h c hc q hq, fun h c hc q hq => h q ⟨c, hc, hq⟩⟩
  rw [some_, all_]
  unfold estimatedParameter
  split
  · rename_i h
    simp only [Bool.or_eq_true, List.any_eq_true, bne_iff_ne] at h
    constructor
    · simp
    · rintro ⟨hs, hr, -⟩
      rcases h with h | ⟨s, hm, hn⟩
      · simp [hr] at h
      · exact absurd (hs s hm) hn
  · rename_i h
    simp only [Bool.or_eq_true, List.any_eq_true, bne_iff_ne, not_or, not_exists, not_and, Bool.not_eq_true] at h
    have shown_ : ∀ s ∈ d.shown, s = d.newest := fun s hs => Classical.not_not.1 (h.2 s hs)
    cases d.changed.flatten with
    | nil => simp
    | cons q rest =>
      by_cases hq : (rest.all (· == p) && d.isFirstOrder p) = true ∧ q = p
      · obtain ⟨hq, rfl⟩ := hq
        have hq' := hq
        simp only [Bool.and_eq_true, List.all_eq_true, beq_iff_eq] at hq'
        simp only [hq, ite_true, true_iff]
        refine ⟨shown_, h.1, List.mem_cons_self, fun r hr => ?_, hq'.2⟩
        exact (List.mem_cons.1 hr).elim id (hq'.1 r)
      · constructor
        · intro e
          simp only at e
          split at e
          · rename_i hc
            cases e; exact absurd ⟨hc, rfl⟩ hq
          · cases e
        · rintro ⟨-, -, -, hall, hf⟩
          have e : q = p := hall q List.mem_cons_self
          refine absurd ⟨?_, e⟩ hq
          simp only [Bool.and_eq_true, List.all_eq_true, beq_iff_eq]
          exact ⟨fun r hr => hall r (List.mem_cons_of_mem _ hr), hf⟩

structure Answer where
  value : Int
  shape : Nat
  deriving DecidableEq, Repr, Inhabited

/-- How many answers go together, from the newest on. -/
def answersTogether : List Answer → Nat
  | [] => 0
  | a :: rest => 1 + (rest.takeWhile fun b => b.shape == a.shape).length

/-- Every answer that is drawn from has the newest's structure. -/
theorem together_one_structure (newest : Answer) (rest : List Answer) :
    ∀ a ∈ (newest :: rest).take (answersTogether (newest :: rest)), a.shape = newest.shape := by
  intro a ha
  rw [answersTogether, Nat.add_comm, List.take_succ_cons, List.mem_cons] at ha
  rcases ha with rfl | ha
  · rfl
  · have e : rest.take (rest.takeWhile fun b => b.shape == newest.shape).length =
        rest.takeWhile fun b => b.shape == newest.shape :=
      (List.prefix_iff_eq_take.1 (List.takeWhile_prefix _)).symm
    rw [e] at ha
    simpa using List.all_eq_true.1 (List.all_takeWhile (l := rest) (p := fun b => b.shape == newest.shape)) a ha

/-- Nothing is drawn from across another structure: the first answer that is left out has another one. -/
theorem together_ends_at_another (newest : Answer) (rest : List Answer) (next : Answer) (after : List Answer)
    (h : (newest :: rest).drop (answersTogether (newest :: rest)) = next :: after) : next.shape ≠ newest.shape := by
  rw [answersTogether, Nat.add_comm, List.drop_succ_cons] at h
  induction rest with
  | nil => simp at h
  | cons b rest ih =>
    by_cases hb : b.shape = newest.shape
    · simp only [List.takeWhile_cons, hb, beq_self_eq_true, ite_true, List.length_cons, List.drop_succ_cons] at h
      exact ih h
    · have hb' : (b.shape == newest.shape) = false := by simpa using hb
      simp only [List.takeWhile_cons, hb', Bool.false_eq_true, ite_false, List.length_nil, List.drop_zero,
        List.cons.injEq] at h
      rw [← h.1]; exact hb

/-- Whether a sample at `value`, which differs from the newest answer in `changed`, may be estimated. -/
def isEstimable (pointer : Nat) (value : Int) (changed : List Nat) : List Answer → Bool
  | [] => false
  | newest :: rest => changed.all (· == pointer) && !(newest :: rest).any fun a =>
      a.shape != newest.shape && decide (min newest.value value ≤ a.value) && decide (a.value ≤ max newest.value value)

/-- Whether a value lies between two others, or is one of them. -/
def Between (a x b : Int) : Prop := (a ≤ x ∧ x ≤ b) ∨ (b ≤ x ∧ x ≤ a)

/--
A sample is estimated exactly where it differs in no parameter but the dragged one, and no answer of another structure
lies between the newest answer and the sample, on either of them included.
-/
theorem estimable_iff (pointer : Nat) (value : Int) (changed : List Nat) (newest : Answer) (rest : List Answer) :
    isEstimable pointer value changed (newest :: rest) = true ↔
      (∀ q ∈ changed, q = pointer) ∧
        ∀ a ∈ newest :: rest, a.shape ≠ newest.shape → ¬ Between newest.value a.value value := by
  simp only [isEstimable, Bool.and_eq_true, List.all_eq_true, beq_iff_eq, Bool.not_eq_true', List.any_eq_false,
    bne_iff_ne, decide_eq_true_eq, not_and, Between]
  refine and_congr Iff.rfl ⟨fun h a ha hs => ?_, fun h a ha hs => ?_⟩
  · have := h a ha
    by_cases h1 : min newest.value value ≤ a.value
    · have := this ⟨hs, h1⟩; omega
    · omega
  · have := h a ha hs.1; omega

end TableWait

#print axioms TableWait.estimated_iff
#print axioms TableWait.together_one_structure
#print axioms TableWait.together_ends_at_another
#print axioms TableWait.estimable_iff
