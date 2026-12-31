import Signals
/-!
# What happens at an instant

Between events a model moves on and its accounts are those of every moment. At an event something changes at once: a
part begins, a group lets go, or a thing lands and its speeds jump. This file says what each does to the energy that the
model keeps. `mathlib/RealEnergy.lean` puts the stretches and the events together.
-/
namespace Phys
open Lean Grind
variable {K : Type} [Number K] {G : Type}

/-- **A part that begins brings in exactly the energy that it keeps from then on.** That is a power from outside: what
begins stretched has been stretched by someone. -/
theorem begins_brings (n : Nat) (model : List (Element K G)) (el : Element K G) (μ : Moment K G) :
    energy n (el :: model) μ = energy n model μ + el.holds n μ := by
  simp only [energy, total]; grind

/-- **What lets go takes its energy with it.** Where everything is and how fast it moves stays as it is, and more groups
have let go than before. If no element keeps less than nothing, the model keeps no more than before. -/
theorem letting_go_loses {n : Nat} {model : List (Element K G)} {μ ν : Moment K G} (see : ν.see = μ.see) (v : ν.v = μ.v)
    (more : ∀ g, μ.gone g = true → ν.gone g = true) (none_less : ∀ el ∈ model, 0 ≤ el.holds n μ) :
    energy n model ν ≤ energy n model μ := by
  have each : 0 ≤ total model (fun el => el.holds n μ + (-1) * el.holds n ν) := by
    refine total_nonneg (fun el m => ?_)
    have pos := none_less el m
    by_cases b : el.off ν = true
    · have : el.holds n ν = 0 := by simp only [Element.holds, b, ite_true]
      rw [this]; grind
    · have a : ¬ el.off μ = true := by
        intro a
        apply b
        unfold Element.off at a ⊢
        cases g : el.group with
        | none => rw [g] at a; exact nomatch a
        | some g' => rw [g] at a; exact more g' a
      have : el.holds n ν = el.holds n μ := by
        have eh : el.h ν = el.h μ := by unfold Element.h; rw [see]
        have er : el.r n ν = el.r n μ := by unfold Element.r; rw [see, v]
        simp only [Element.holds, a, b, eh, er]
      rw [this]; grind
  rw [total_add, total_times] at each
  unfold energy; grind

/-- What an element answers when the speeds jump from `v` to `w`. `p` are its blows, efforts added up over the instant.

What carries answers with its change of speed. A bound is hit from inside, only pushes away, and gives back the share
`back` of the speed, or lets the thing part faster than that and then does not push. What rubs works against the mean of
the speeds before and after. All else has no blow: an effort that has a greatest size adds up to nothing in an instant. -/
def Element.Jumps (n : Nat) (el : Element K G) (μ : Moment K G) (w : Nat → K) (p : Nat → K) : Prop :=
  let r := fun j => (el.measure j).rate n μ.see μ.v
  let r' := fun j => (el.measure j).rate n μ.see w
  if el.off μ = true then ∀ j, j < el.k → p j = 0
  else match el.law with
    | .carries m => ∀ j, j < el.k → p j = m * (r' j - r j)
    | .bounds _ _ => ∀ j, j < el.k → p j = 0 ∨ (0 ≤ p j * r j ∧ r' j = -(el.back.getD 0) * r j)
    | .rubs _ => 0 ≤ dot el.k p (fun j => r' j + r j)
    | _ => ∀ j, j < el.k → p j = 0

/-- **Speeds that jump do not make energy,** however many things land at once: if every element answers the jump, the
blows cancel at every coordinate, what carries does so with no less than nothing and no bound gives back more than it
took, then the model keeps no more after than before. What rubs has to work against the mean of the two speeds: a law
that works against the speed after alone can make energy where a slip turns round. -/
theorem jump_loses {n : Nat} {model : List (Element K G)} {μ ν : Moment K G} (see : ν.see = μ.see) (gone : ν.gone = μ.gone)
    (p : Nat → Nat → K) (jumps : ∀ el ∈ model, el.Jumps n μ ν.v (p el.id))
    (cancel : ∀ i, i < n → push model { μ with eff := p } i = 0)
    (backs : ∀ el ∈ model, el.back.getD 0 ≤ 1) :
    energy n model ν ≤ energy n model μ := by
  have work := virtual_work n model { μ with eff := p } cancel (fun i => ν.v i + μ.v i)
  have split : ∀ el : Element K G, (fun j => (el.measure j).rate n μ.see (fun i => ν.v i + μ.v i))
      = fun j => (el.measure j).rate n μ.see ν.v + (el.measure j).rate n μ.see μ.v := by
    intro el; funext j
    simp only [Measure.rate]
    rw [← sum_add]
    exact sum_same (fun i _ => by grind)
  have each : 0 ≤ total model (fun el => dot el.k (p el.id) (fun j => (el.measure j).rate n μ.see (fun i => ν.v i + μ.v i))
      + (-2) * el.holds n ν + 2 * el.holds n μ) := by
    refine total_nonneg (fun el m => ?_)
    have jump := jumps el m
    have back := backs el m
    have off : el.off ν = el.off μ := by unfold Element.off; rw [gone]
    have eh : el.h ν = el.h μ := by unfold Element.h; rw [see]
    rw [split el]
    simp only [Element.holds, off, eh]
    simp only [Element.Jumps] at jump
    by_cases g : el.off μ = true
    · simp only [g, ite_true] at jump ⊢
      unfold dot
      rw [sum_zero (fun j hj => by rw [jump j hj]; grind)]; grind
    · simp only [g] at jump ⊢
      have none : (∀ j, j < el.k → p el.id j = 0) →
          dot el.k (p el.id) (fun j => (el.measure j).rate n μ.see ν.v + (el.measure j).rate n μ.see μ.v) = 0 := by
        intro z; unfold dot; exact sum_zero (fun j hj => by rw [z j hj]; grind)
      cases law : el.law with
      | carries mass =>
        rw [law] at jump
        simp only [Law.held] at jump ⊢
        have : dot el.k (p el.id) (fun j => (el.measure j).rate n μ.see ν.v + (el.measure j).rate n μ.see μ.v)
            = mass * dot el.k (fun j => (el.measure j).rate n μ.see ν.v) (fun j => (el.measure j).rate n μ.see ν.v)
              + (-mass) * dot el.k (fun j => (el.measure j).rate n μ.see μ.v) (fun j => (el.measure j).rate n μ.see μ.v) := by
          unfold dot
          rw [← sum_times, ← sum_times, ← sum_add]
          exact sum_same (fun j hj => by rw [jump j hj]; grind)
        have r1 : el.r n μ = fun j => (el.measure j).rate n μ.see μ.v := rfl
        have r2 : el.r n ν = fun j => (el.measure j).rate n μ.see ν.v := by unfold Element.r; rw [see]
        rw [this, r1, r2]; grind
      | bounds lo hi =>
        rw [law] at jump
        simp only [Law.held] at jump ⊢
        have : 0 ≤ dot el.k (p el.id) (fun j => (el.measure j).rate n μ.see ν.v + (el.measure j).rate n μ.see μ.v) := by
          unfold dot
          refine sum_nonneg (fun j hj => ?_)
          cases jump j hj with
          | inl z => rw [z]; grind
          | inr both =>
            have := mul_nonneg (show 0 ≤ 1 - el.back.getD 0 by grind) both.1
            simp only [both.2]; grind
        grind
      | rubs most =>
        rw [law] at jump
        simp only [Law.held] at jump ⊢
        have j2 : 0 ≤ dot el.k (p el.id) (fun j => (el.measure j).rate n μ.see ν.v + (el.measure j).rate n μ.see μ.v) := by
          simpa using jump
        grind
      | responds held still answer =>
        rw [law] at jump
        simp only [Law.held]
        rw [none (by simpa using jump)]; grind
      | passes t => rw [law] at jump; simp only [Law.held]; rw [none (by simpa using jump)]; grind
      | gives u => rw [law] at jump; simp only [Law.held]; rw [none (by simpa using jump)]; grind
      | sets x y z => rw [law] at jump; simp only [Law.held]; rw [none (by simpa using jump)]; grind
  simp only [Element.e] at work
  rw [total_add, total_add, total_times, total_times, work] at each
  unfold energy; grind

#print axioms Phys.begins_brings
#print axioms Phys.letting_go_loses
#print axioms Phys.jump_loses
end Phys
