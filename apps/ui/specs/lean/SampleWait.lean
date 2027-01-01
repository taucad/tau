/-!
SampleWait — whether a parameter drag's sample is held for a program that is on its way
(`apps/ui/app/utils/sample-wait.ts`).

Two of the questions plan the sample, which runs the whole program: whether it is drawn now, and whether the awaited
program would draw it. An answer here is the decision and how many of those two were asked. `heldBefore` asked them first,
as built in #3968, so each step of a program was planned here and again where it was drawn. `held` asks first what costs
nothing. It is checked against the TypeScript through the goldens `TableWaitOracle.lean` writes
(`sample-wait.differential.test.ts`), which hold every case there is. That the four facts are told rightly, and that
neither question changes anything, is the caller's part and not modelled.

The runner takes the theorems of one directory from one namespace, which is why this one is `TableWait`.
-/
namespace TableWait

/-- What is on its way to the panes. -/
inductive Awaited where
  | nothing | check | program
  deriving DecidableEq, Repr

/-- Whether what is on its way is a reason to hold a sample: a drag the kernel answers does not pause for a check. -/
def isReason (a : Awaited) (scrubbed : Bool) : Bool :=
  match a with
  | .nothing => false
  | .check => !scrubbed
  | .program => true

/-- The decision, and how many of the two costly questions it asked. -/
def held (a : Awaited) (scrubbed drawn expected : Bool) : Bool × Nat :=
  if isReason a scrubbed then (if drawn then (false, 1) else (expected, 2)) else (false, 0)

/-- As built before: drawn now, then expected, then whether anything is on its way. -/
def heldBefore (a : Awaited) (scrubbed drawn expected : Bool) : Bool × Nat :=
  if drawn then (false, 1) else (expected && isReason a scrubbed, 2)

/-- The order changes no answer. -/
theorem order_keeps_answer (a : Awaited) (scrubbed drawn expected : Bool) :
    (held a scrubbed drawn expected).1 = (heldBefore a scrubbed drawn expected).1 := by
  cases a <;> cases scrubbed <;> cases drawn <;> cases expected <;> rfl

/-- It never asks more. -/
theorem order_asks_no_more (a : Awaited) (scrubbed drawn expected : Bool) :
    (held a scrubbed drawn expected).2 ≤ (heldBefore a scrubbed drawn expected).2 := by
  cases a <;> cases scrubbed <;> cases drawn <;> cases expected <;> decide

/-- With nothing on its way no sample is planned here, so a step is planned once, where it is drawn. -/
theorem nothing_awaited_asks_nothing (scrubbed drawn expected : Bool) :
    held .nothing scrubbed drawn expected = (false, 0) := by
  rfl

/-- The counterexample: a program's own step, with nothing on its way, was planned here too. -/
theorem before_planned_each_step (scrubbed expected : Bool) :
    (heldBefore .nothing scrubbed true expected).2 = 1 := by
  rfl

/-- A sample that is drawn now is never held. -/
theorem drawn_not_held (a : Awaited) (scrubbed expected : Bool) : (held a scrubbed true expected).1 = false := by
  cases a <;> cases scrubbed <;> rfl

end TableWait

#print axioms TableWait.order_keeps_answer
#print axioms TableWait.order_asks_no_more
#print axioms TableWait.nothing_awaited_asks_nothing
#print axioms TableWait.before_planned_each_step
#print axioms TableWait.drawn_not_held
